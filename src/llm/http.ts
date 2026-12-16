import type { LlmModelConfig } from './config.js';
import {
  LLMError,
  classifyFailure,
  isRetryableStatus,
  numericStatus,
  parseRetryAfter,
  retryAfterFromHeaders,
} from './errors.js';
import { providerMeta } from './providerMeta.js';
import { parseSseLine } from './stream.js';
import type { LLMRequest } from './types.js';

export { LLMError, isRetryableStatus, parseRetryAfter, retryAfterFromHeaders };

export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000;

export function requestTimeoutMs(model: Pick<LlmModelConfig, 'requestTimeoutMs'>): number {
  return model.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
}

export function streamIdleTimeoutMs(model: Pick<LlmModelConfig, 'streamIdleTimeoutMs'>): number {
  return model.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
}

/** Exponential delay with jitter, capped so a single wait cannot stall a task. */
export function backoffDelay(attempt: number, baseMs: number, maxMs = 10_000): number {
  const exponential = Math.min(baseMs * 2 ** attempt, maxMs);
  return exponential + Math.floor(Math.random() * Math.max(1, baseMs));
}

export interface CombinedSignal {
  signal: AbortSignal;
  abort: () => void;
  /** Remove the listener and timer. Call when the body is fully consumed. */
  cleanup: () => void;
}

/** Combine caller cancellation with a total request deadline. */
export function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): CombinedSignal {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  timer.unref?.();
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

export function cancelled(provider: string, model: string, cause?: unknown): LLMError {
  return new LLMError('opsh: LLM request cancelled', {
    provider,
    model,
    kind: 'aborted',
    phase: 'request',
    retryable: false,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function timedOut(provider: string, model: string, timeoutMs: number, phase: 'request' | 'stream', cause?: unknown): LLMError {
  return new LLMError(`opsh: ${provider} request timed out (${timeoutMs}ms)`, {
    provider,
    model,
    kind: 'timeout',
    phase,
    retryable: true,
    ...(cause !== undefined ? { cause } : {}),
  });
}

interface IdleReadOptions {
  provider: string;
  model: string;
  idleMs: number;
  requestSignal: AbortSignal;
  callerSignal?: AbortSignal | undefined;
  abort: () => void;
}

/**
 * Read one stream chunk with a per-chunk idle deadline. The timer resets on
 * every call, so the caller invokes this around each `reader.read()`.
 */
function readWithIdleTimeout<T>(
  read: () => Promise<T>,
  options: IdleReadOptions,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      options.requestSignal.removeEventListener('abort', onAbort);
    };
    const finish = (fn: (value: T) => void, value: T): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const finishError = (error: LLMError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = (): void => {
      if (settled) return;
      if (options.callerSignal?.aborted) {
        finishError(cancelled(options.provider, options.model));
      } else {
        finishError(timedOut(options.provider, options.model, options.idleMs, 'stream'));
      }
    };

    if (options.requestSignal.aborted) {
      onAbort();
      return;
    }
    options.requestSignal.addEventListener('abort', onAbort, { once: true });

    if (options.idleMs > 0) {
      timer = setTimeout(() => {
        options.abort();
        finishError(timedOut(options.provider, options.model, options.idleMs, 'stream'));
      }, options.idleMs);
      timer.unref?.();
    }

    read().then(
      (value) => finish(resolve, value),
      (error: unknown) => finishError(
        error instanceof LLMError
          ? error
          : classifyFailure({
              provider: options.provider,
              model: options.model,
              phase: 'stream',
              cause: error,
              message: error instanceof Error ? error.message : String(error),
            }),
      ),
    );
  });
}

/** One provider endpoint and the model served there. */
export interface ProviderEndpoint {
  provider: string;
  model: string;
  url: string;
  headers: Record<string, string>;
  config: LlmModelConfig;
}

/** How a provider reads its own wire format. */
export interface ResponseReader<Json> {
  /** A complete JSON body, from endpoints that do not stream. */
  onJson(json: Json): void;
  /** One parsed SSE payload and its raw text. Return true when the response is complete. */
  onEvent(event: Json, raw: string): boolean | void;
}

/**
 * Send one request and feed its body to `reader`. Cancellation, the total
 * deadline, the stream idle deadline, and error classification are handled
 * here, so every provider fails with the same `LLMError` shape. Retrying is
 * owned by `runModelCall`.
 */
export async function postAndRead<Json>(
  endpoint: ProviderEndpoint,
  body: unknown,
  reader: ResponseReader<Json>,
  signal?: AbortSignal,
): Promise<void> {
  const { provider, model, config } = endpoint;
  const timeoutMs = requestTimeoutMs(config);
  const combined = combineSignals(signal, timeoutMs);
  let phase: 'request' | 'stream' = 'request';
  try {
    const response = await fetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      body: JSON.stringify(body),
      signal: combined.signal,
    });
    const { status } = response;
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 2_000);
      debugLog('error', { provider, model, status });
      throw classifyFailure({ provider, model, phase, status, headers: response.headers, body: detail });
    }
    debugLog('response', { provider, model, status });
    phase = 'stream';
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json') || !response.body) {
      reader.onJson((await response.json()) as Json);
      return;
    }
    await readEventStream(response.body, reader, {
      provider,
      model,
      idleMs: streamIdleTimeoutMs(config),
      requestSignal: combined.signal,
      callerSignal: signal,
      abort: combined.abort,
    });
  } catch (error) {
    if (error instanceof LLMError) throw error;
    if (signal?.aborted) throw cancelled(provider, model, error);
    if (combined.signal.aborted) throw timedOut(provider, model, timeoutMs, phase, error);
    throw classifyFailure({
      provider,
      model,
      phase,
      cause: error,
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    combined.cleanup();
  }
}

async function readEventStream<Json>(
  body: ReadableStream<Uint8Array>,
  reader: ResponseReader<Json>,
  options: IdleReadOptions,
): Promise<void> {
  const source = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  /** Returns true when the response is complete. */
  const processLine = (line: string): boolean => {
    const parsed = parseSseLine(line);
    if (!parsed) return false;
    if (parsed.kind === 'done') return true;
    let event: Json;
    try {
      event = JSON.parse(parsed.data) as Json;
    } catch {
      // Skip a malformed chunk; the next valid one can still complete the response.
      return false;
    }
    return reader.onEvent(event, parsed.data) === true;
  };

  try {
    while (true) {
      const { done, value } = await readWithIdleTimeout(() => source.read(), options);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        if (processLine(buffer.slice(0, newline))) return;
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    }
    processLine(buffer);
  } finally {
    await source.cancel().catch(() => undefined);
    source.releaseLock();
  }
}

/** An error object sent inside a 200 response. */
export interface PayloadError {
  message?: string;
  code?: string | number;
  type?: string;
  status?: string | number;
}

export function payloadFailure(
  endpoint: Pick<ProviderEndpoint, 'provider' | 'model'>,
  error: PayloadError,
  raw: string,
): LLMError {
  const status = numericStatus(error.code) ?? numericStatus(error.status);
  return classifyFailure({
    provider: endpoint.provider,
    model: endpoint.model,
    phase: 'stream',
    ...(status !== undefined ? { status } : {}),
    data: error,
    body: raw,
    ...(error.message ? { message: error.message } : {}),
  });
}

/** Output limit and temperature after the model's own configuration is applied. */
export function requestLimits(
  config: LlmModelConfig,
  request: LLMRequest,
): { maxTokens: number; temperature?: number } {
  const maxTokens = Math.min(request.maxTokens, config.maxOutputTokens ?? request.maxTokens);
  // A configured null means that the model rejects the parameter.
  if (config.temperature === null) return { maxTokens };
  const temperature = config.temperature ?? request.temperature;
  return { maxTokens, ...(temperature !== undefined ? { temperature } : {}) };
}

/** Endpoint URL of an OpenAI-style API, accepting a base URL that already has the path. */
export function openAIEndpoint(
  model: LlmModelConfig,
  provider: 'openai' | 'openai-responses',
  suffix: string,
): string {
  const base =
    model.baseURL ??
    (model.provider === provider ? providerMeta(provider).defaultBaseURL : undefined);
  if (!base) {
    throw new Error(
      `opsh: model "${model.id}" uses provider ${model.provider} but has no baseURL. Set llm.models[].baseURL or a preset.`,
    );
  }
  const trimmed = base.replace(/\/+$/, '');
  const [pathname, query] = trimmed.split('?');
  const path = pathname!.endsWith(suffix) ? pathname! : `${pathname}${suffix}`;
  return query ? `${path}?${query}` : path;
}

/** Headers of an OpenAI-style API. Local endpoints have no key. */
export function openAIHeaders(config: LlmModelConfig, key: string | undefined): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...(key
      ? config.apiKeyHeader
        ? { [config.apiKeyHeader]: key }
        : { authorization: `Bearer ${key}` }
      : {}),
    ...(config.headers ?? {}),
  };
}

/** Opt-in JSON logging that never includes prompts, keys, or response bodies. */
export function debugLog(scope: string, data: Record<string, unknown>): void {
  if (!process.env.OPSH_LLM_DEBUG) return;
  try {
    process.stderr.write(`[opsh:llm] ${scope} ${JSON.stringify(data)}\n`);
  } catch {
    // Debug output is best effort.
  }
}
