import { describe, expect, it } from 'vitest';
import { LLMError } from '../../../src/llm/errors.js';
import { policyFromConfig, runModelCall, type RetryInfo } from '../../../src/llm/retry.js';
import type { LLMProvider, LLMRequest, LLMResponse, LLMStreamEvent } from '../../../src/llm/types.js';

const request: LLMRequest = {
  system: '',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  tools: [],
  maxTokens: 16,
};

function response(text: string): LLMResponse {
  return {
    content: [{ type: 'text', text }],
    stopReason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

class ScriptedProvider implements LLMProvider {
  readonly name = 'scripted';
  readonly model = 'model';
  calls = 0;

  constructor(
    private readonly run: (
      call: number,
      onEvent: (event: LLMStreamEvent) => void,
    ) => Promise<LLMResponse>,
  ) {}

  async stream(
    _request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    _signal?: AbortSignal,
  ): Promise<LLMResponse> {
    this.calls++;
    return this.run(this.calls, onEvent);
  }
}

function rateLimit(attempt: number, retryAfterMs?: number): LLMError {
  return new LLMError(`rate limited ${attempt}`, {
    provider: 'scripted',
    model: 'model',
    kind: 'rate_limit',
    status: 429,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    retryable: true,
  });
}

function policy(patch: Partial<Parameters<typeof policyFromConfig>[0]> = {}) {
  const value = policyFromConfig({
    maxRetries: 2,
    baseDelayMs: 1,
    maxDelayMs: 2,
    maxElapsedMs: 10_000,
    ...patch,
  });
  value.random = () => 1;
  return value;
}

describe('runModelCall retries', () => {
  it('retries a transient failure before output and records each attempt', async () => {
    const provider = new ScriptedProvider(async (call) => {
      if (call < 3) throw rateLimit(call);
      return response('ok');
    });
    const retries: RetryInfo[] = [];
    const result = await runModelCall({
      provider,
      request,
      policy: policy(),
      onEvent: () => undefined,
      onRetry: (info) => retries.push(info),
    });
    expect(provider.calls).toBe(3);
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(retries.map((item) => item.attempt)).toEqual([2, 3]);
    expect(retries[0]?.message).toContain('rate limited');
  });

  it('does not retry after assistant output has started', async () => {
    const provider = new ScriptedProvider(async (_call, onEvent) => {
      onEvent({ type: 'text-delta', text: 'partial' });
      throw rateLimit(1);
    });
    await expect(
      runModelCall({
        provider,
        request,
        policy: policy(),
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ kind: 'rate_limit' });
    expect(provider.calls).toBe(1);
  });

  it('does not retry terminal failures', async () => {
    const provider = new ScriptedProvider(async () => {
      throw new LLMError('bad key', {
        provider: 'scripted',
        model: 'model',
        kind: 'auth',
        status: 401,
        retryable: false,
      });
    });
    await expect(
      runModelCall({
        provider,
        request,
        policy: policy(),
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ kind: 'auth' });
    expect(provider.calls).toBe(1);
  });

  it('stops when the provider delay exceeds the remaining retry budget', async () => {
    const provider = new ScriptedProvider(async () => {
      throw rateLimit(1, 60_000);
    });
    await expect(
      runModelCall({
        provider,
        request,
        policy: policy({ maxElapsedMs: 1_000 }),
        onEvent: () => undefined,
      }),
    ).rejects.toThrow(/retry budget/);
    expect(provider.calls).toBe(1);
  });

  it('caps repeated timeout retries separately from the general attempt budget', async () => {
    const provider = new ScriptedProvider(async () => {
      throw new LLMError('timed out', {
        provider: 'scripted',
        model: 'model',
        kind: 'timeout',
        retryable: true,
      });
    });
    await expect(
      runModelCall({
        provider,
        request,
        policy: policy({ maxRetries: 5, timeoutRetryLimit: 1 }),
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ kind: 'timeout' });
    expect(provider.calls).toBe(2);
  });

  it('bounds one attempt by the remaining model-call budget', async () => {
    const provider: LLMProvider = {
      name: 'scripted',
      model: 'model',
      async stream(_request, _onEvent, signal) {
        return new Promise<LLMResponse>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error('aborted'));
            return;
          }
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    };
    const started = Date.now();
    await expect(
      runModelCall({
        provider,
        request,
        policy: policy({ maxElapsedMs: 100 }),
        onEvent: () => undefined,
      }),
    ).rejects.toThrow(/budget/);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('cancels an in-flight backoff wait', async () => {
    const provider = new ScriptedProvider(async () => {
      throw rateLimit(1);
    });
    const controller = new AbortController();
    let scheduled: (() => void) | undefined;
    const scheduledPromise = new Promise<void>((resolve) => {
      scheduled = resolve;
    });
    const run = runModelCall({
      provider,
      request,
      policy: policy({ baseDelayMs: 5_000, maxDelayMs: 5_000, maxElapsedMs: 10_000 }),
      signal: controller.signal,
      onEvent: () => undefined,
      onRetry: () => scheduled?.(),
    });
    await scheduledPromise;
    controller.abort();
    await expect(run).rejects.toMatchObject({ kind: 'aborted' });
    expect(provider.calls).toBe(1);
  });
});
