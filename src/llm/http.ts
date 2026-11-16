export interface LLMErrorOptions {
  provider: string;
  model: string;
  status?: number;
  retryable?: boolean;
  cause?: unknown;
}

/** One normalized error shape so the TUI and retry logic agree on failures. */
export class LLMError extends Error {
  readonly provider: string;
  readonly model: string;
  readonly status?: number;
  readonly retryable: boolean;
  override readonly cause?: unknown;

  constructor(message: string, options: LLMErrorOptions) {
    super(message);
    this.name = 'LLMError';
    this.provider = options.provider;
    this.model = options.model;
    if (options.status !== undefined) this.status = options.status;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.max(0, Math.min(at - Date.now(), 30_000));
  return undefined;
}

export function backoffDelay(attempt: number, baseMs: number): number {
  const exponential = Math.min(baseMs * 2 ** attempt, 10_000);
  return exponential + Math.floor(Math.random() * Math.max(1, baseMs));
}

export interface CombinedSignal {
  signal: AbortSignal;
  /** Remove the listener and timer. Call when the body is fully consumed. */
  cleanup: () => void;
}

/** Combine caller cancellation with a total request timeout. */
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
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LLMError('opsh: LLM request cancelled', { provider: 'llm', model: '', retryable: false }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    timer.unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new LLMError('opsh: LLM request cancelled', { provider: 'llm', model: '', retryable: false }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface FetchRetryOptions {
  provider: string;
  model: string;
  maxRetries: number;
  baseDelayMs: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface RetryResponse {
  response: Response;
  /** Combined caller + timeout signal for the response body. */
  signal: AbortSignal;
  /** Clear the timeout/listener once the response body is consumed. */
  cleanup: () => void;
}

/**
 * Fetch with cancellation, a total request timeout, and retries for transient
 * statuses and network failures. Retries only cover the request itself; a
 * failure while reading a successful stream is surfaced to the caller.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: FetchRetryOptions,
): Promise<RetryResponse> {
  const maxRetries = Math.max(0, options.maxRetries);
  for (let attempt = 0; ; attempt++) {
    const combined = combineSignals(options.signal, options.timeoutMs);
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: combined.signal });
    } catch (error) {
      combined.cleanup();
      if (options.signal?.aborted) {
        throw new LLMError('opsh: LLM request cancelled', {
          provider: options.provider,
          model: options.model,
          retryable: false,
          cause: error,
        });
      }
      if (attempt >= maxRetries) {
        throw new LLMError(
          `opsh: cannot reach ${options.provider} endpoint: ${(error as Error).message}`,
          {
            provider: options.provider,
            model: options.model,
            retryable: true,
            cause: error,
          },
        );
      }
      await sleep(backoffDelay(attempt, options.baseDelayMs), options.signal);
      continue;
    }

    if (response.ok) {
      debugLog('response', {
        provider: options.provider,
        model: options.model,
        status: response.status,
        attempt,
      });
      return { response, signal: combined.signal, cleanup: combined.cleanup };
    }

    const status = response.status;
    const detail = (await response.text().catch(() => '')).slice(0, 500);
    const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
    combined.cleanup();
    debugLog('error', { provider: options.provider, model: options.model, status, attempt });
    if (!isRetryableStatus(status) || attempt >= maxRetries) {
      throw new LLMError(
        `opsh: ${options.provider} request failed (${options.model}) with HTTP ${status}: ${detail}`,
        {
          provider: options.provider,
          model: options.model,
          status,
          retryable: isRetryableStatus(status),
        },
      );
    }
    await sleep(retryAfter ?? backoffDelay(attempt, options.baseDelayMs), options.signal);
  }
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
