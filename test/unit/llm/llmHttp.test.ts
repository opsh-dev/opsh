import { describe, expect, it } from 'vitest';
import { LLMError, backoffDelay, isRetryableStatus, parseRetryAfter } from '../../../src/llm/http.js';

describe('LLM transport helpers', () => {
  it('classifies transient statuses', () => {
    for (const status of [408, 409, 425, 429, 500, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 422]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });

  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('not-a-date')).toBeUndefined();
    expect(parseRetryAfter(new Date(Date.now() + 1000).toUTCString())).toBeGreaterThan(0);
  });

  it('grows the backoff delay with the attempt', () => {
    expect(backoffDelay(0, 100)).toBeLessThan(250);
    expect(backoffDelay(3, 100)).toBeGreaterThanOrEqual(800);
  });

  it('carries provider, model, status, and retryability', () => {
    const error = new LLMError('nope', {
      provider: 'openai',
      model: 'gpt',
      status: 429,
      retryable: true,
    });
    expect(error).toMatchObject({
      name: 'LLMError',
      provider: 'openai',
      model: 'gpt',
      status: 429,
      retryable: true,
    });
    expect(error.message).toBe('nope');
  });
});
