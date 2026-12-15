import type { LlmModelConfig } from './config.js';
import {
  LLMError,
  classifyFailure,
  isRetryableStatus,
  parseRetryAfter,
  retryAfterFromHeaders,
} from './errors.js';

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

interface CombinedSignal {
  signal: AbortSignal;
  abort: () => void;
  /** Remove the listener and timer. Call when the body is fully consumed. */
  cleanup: () => void;
}

/** Combine caller cancellation with a total request deadline. */
function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): CombinedSignal {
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

function cancelled(provider: string, model: string, cause?: unknown): LLMError {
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

export interface FetchOnceOptions {
  provider: string;
  model: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface FetchResponse {
  response: Response;
  /** Combined caller + timeout signal for the response body. */
  signal: AbortSignal;
  /** Abort the request when a stream-idle watchdog expires. */
  abort: () => void;
  /** Clear the timeout/listener once the response body is consumed. */
  cleanup: () => void;
}

/**
 * Fetch one attempt with cancellation and a total request deadline. Errors are
 * classified here so every provider sees the same `LLMError` shape. Retrying
 * is owned by `runModelCall`, not this transport helper.
 */
export async function fetchOnce(
  url: string,
  init: RequestInit,
  options: FetchOnceOptions,
): Promise<FetchResponse> {
  const combined = combineSignals(options.signal, options.timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: combined.signal });
    if (response.ok) {
      debugLog('response', {
        provider: options.provider,
        model: options.model,
        status: response.status,
      });
      return {
        response,
        signal: combined.signal,
        abort: combined.abort,
        cleanup: combined.cleanup,
      };
    }

    const status = response.status;
    const detail = (await response.text().catch(() => '')).slice(0, 2_000);
    const headers = response.headers;
    combined.cleanup();
    debugLog('error', { provider: options.provider, model: options.model, status });
    throw classifyFailure({
      provider: options.provider,
      model: options.model,
      phase: 'request',
      status,
      headers,
      body: detail,
    });
  } catch (error) {
    combined.cleanup();
    if (error instanceof LLMError) throw error;
    if (options.signal?.aborted) throw cancelled(options.provider, options.model, error);
    if (combined.signal.aborted) {
      throw timedOut(options.provider, options.model, options.timeoutMs, 'request', error);
    }
    throw classifyFailure({
      provider: options.provider,
      model: options.model,
      phase: 'request',
      cause: error,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export interface IdleReadOptions {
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
export function readWithIdleTimeout<T>(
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

/** Opt-in JSON logging that never includes prompts, keys, or response bodies. */
export function debugLog(scope: string, data: Record<string, unknown>): void {
  if (!process.env.OPSH_LLM_DEBUG) return;
  try {
    process.stderr.write(`[opsh:llm] ${scope} ${JSON.stringify(data)}\n`);
  } catch {
    // Debug output is best effort.
  }
}
