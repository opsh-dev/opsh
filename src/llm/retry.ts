import type { LlmConfig, LlmModelConfig } from '../config/types.js';
import { LLMError, classifyFailure, describeRetry } from './errors.js';
import { resolveModel } from './presets.js';
import type { LLMProvider, LLMRequest, LLMResponse, LLMStreamEvent } from './types.js';

export interface LlmRetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  maxElapsedMs: number;
  timeoutRetryLimit?: number;
}

export const DEFAULT_LLM_RETRY: LlmRetryConfig = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 10_000,
  maxElapsedMs: 300_000,
  timeoutRetryLimit: 2,
};

export interface LLMRetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  maxElapsedMs: number;
  timeoutRetryLimit: number;
  random: () => number;
  sleep: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

export interface RetryInfo {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  retryAt: number;
  error: LLMError;
  /** Short text suitable for the retry line in the TUI. */
  message: string;
}

export interface RunModelCallInput {
  provider: LLMProvider;
  request: LLMRequest;
  signal?: AbortSignal;
  policy: LLMRetryPolicy;
  onEvent: (event: LLMStreamEvent) => void;
  onRetry?: (info: RetryInfo) => void;
}

/** Resolve per-model retry overrides over the global LLM defaults. */
export function retryConfigFor(model: LlmModelConfig | undefined, llm: LlmConfig): LlmRetryConfig {
  const resolved = model ? resolveModel(model, llm) : undefined;
  return {
    maxRetries: resolved?.maxRetries ?? llm.maxRetries,
    baseDelayMs: resolved?.retryBaseDelayMs ?? llm.retryBaseDelayMs,
    maxDelayMs: resolved?.retryMaxDelayMs ?? llm.retryMaxDelayMs,
    maxElapsedMs: resolved?.retryMaxElapsedMs ?? llm.retryMaxElapsedMs,
    timeoutRetryLimit: DEFAULT_LLM_RETRY.timeoutRetryLimit,
  };
}

export function policyFromConfig(config: LlmRetryConfig = DEFAULT_LLM_RETRY): LLMRetryPolicy {
  return {
    maxAttempts: Math.max(1, Math.floor(config.maxRetries) + 1),
    baseDelayMs: Math.max(0, config.baseDelayMs),
    maxDelayMs: Math.max(1, config.maxDelayMs),
    maxElapsedMs: Math.max(1, config.maxElapsedMs),
    timeoutRetryLimit: Math.max(0, config.timeoutRetryLimit ?? 2),
    random: Math.random,
    sleep: abortableSleep,
  };
}

export function abortableSleep(
  ms: number,
  signal: AbortSignal | undefined,
  provider = 'llm',
  model = '',
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new LLMError('opsh: LLM request cancelled', {
          provider,
          model,
          kind: 'aborted',
          retryable: false,
        }),
      );
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    timer.unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(
        new LLMError('opsh: LLM request cancelled', {
          provider,
          model,
          kind: 'aborted',
          retryable: false,
        }),
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function backoffFor(attempt: number, policy: LLMRetryPolicy): number {
  const exponential = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** Math.max(0, attempt - 1),
  );
  // Equal jitter keeps a floor on the wait while still spreading retries.
  const half = exponential / 2;
  return Math.max(1, Math.floor(half + policy.random() * half));
}

function budgetError(error: LLMError, maxElapsedMs: number): LLMError {
  return new LLMError(
    `${error.message} (retry budget ${Math.round(maxElapsedMs / 1000)}s exhausted)`,
    {
      provider: error.provider,
      model: error.model,
      kind: error.kind,
      phase: error.phase,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.code !== undefined ? { code: error.code } : {}),
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(error.detail !== undefined ? { detail: error.detail } : {}),
      retryable: error.retryable,
      ...(error.cause !== undefined ? { cause: error.cause } : {}),
    },
  );
}

interface AttemptDeadline {
  signal: AbortSignal;
  expired: () => boolean;
  cleanup: () => void;
}

/** Bound one attempt by the remaining model-call budget as well as caller cancellation. */
function attemptDeadline(caller: AbortSignal | undefined, remainingMs: number): AttemptDeadline {
  const controller = new AbortController();
  let expired = false;
  const onCallerAbort = (): void => controller.abort();
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, Math.max(1, remainingMs));
  timer.unref?.();
  return {
    signal: controller.signal,
    expired: () => expired,
    cleanup: () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', onCallerAbort);
    },
  };
}

function budgetTimeout(provider: string, model: string, maxElapsedMs: number): LLMError {
  return new LLMError(
    `opsh: ${provider} model call budget (${Math.round(maxElapsedMs / 1000)}s) exhausted`,
    {
      provider,
      model,
      kind: 'timeout',
      retryable: false,
    },
  );
}

/**
 * Run one model call with bounded, visible retries. A failed attempt is retried
 * only when nothing has been emitted yet, so partial answers are never replayed
 * into the transcript and tool-call execution is never duplicated.
 */
export async function runModelCall(input: RunModelCallInput): Promise<LLMResponse> {
  const { policy, provider, request } = input;
  const maxAttempts = Math.max(1, policy.maxAttempts);
  const startedAt = Date.now();
  let attempt = 1;
  let timeoutRetries = 0;
  let outputStarted = false;

  for (;;) {
    const attemptBudget = policy.maxElapsedMs - (Date.now() - startedAt);
    if (attemptBudget <= 0) {
      throw budgetTimeout(provider.name, provider.model, policy.maxElapsedMs);
    }
    const deadline = attemptDeadline(input.signal, attemptBudget);
    try {
      return await provider.stream(
        request,
        (event) => {
          outputStarted = true;
          input.onEvent(event);
        },
        deadline.signal,
      );
    } catch (caught) {
      const budgetExpired = deadline.expired();
      if (input.signal?.aborted) {
        throw new LLMError('opsh: LLM request cancelled', {
          provider: provider.name,
          model: provider.model,
          kind: 'aborted',
          retryable: false,
          ...(caught !== undefined ? { cause: caught } : {}),
        });
      }
      if (budgetExpired) {
        throw budgetTimeout(provider.name, provider.model, policy.maxElapsedMs);
      }

      const error =
        caught instanceof LLMError
          ? caught
          : classifyFailure({
              provider: provider.name,
              model: provider.model,
              phase: 'stream',
              cause: caught,
              message: caught instanceof Error ? caught.message : String(caught),
            });

      if (!error.retryable || outputStarted || attempt >= maxAttempts) throw error;

      if (error.kind === 'timeout') {
        if (timeoutRetries >= policy.timeoutRetryLimit) throw error;
        timeoutRetries++;
      }

      const delay = Math.max(backoffFor(attempt, policy), error.retryAfterMs ?? 0);
      const remaining = policy.maxElapsedMs - (Date.now() - startedAt);
      if (remaining <= 0 || delay > remaining) throw budgetError(error, policy.maxElapsedMs);

      const retryAt = Date.now() + delay;
      input.onRetry?.({
        attempt: attempt + 1,
        maxAttempts,
        delayMs: delay,
        retryAt,
        error,
        message: describeRetry(error),
      });

      await policy.sleep(delay, input.signal);
      attempt++;
    } finally {
      deadline.cleanup();
    }
  }
}
