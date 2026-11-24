import { describe, expect, it } from 'vitest';
import {
  classifyFailure,
  describeFailure,
  parseRetryAfter,
  parseRetryDelay,
  retryAfterFromHeaders,
} from '../../../src/llm/errors.js';

function classify(patch: Parameters<typeof classifyFailure>[0]) {
  return classifyFailure({ provider: 'test', model: 'model', ...patch });
}

describe('LLM failure classification', () => {
  it('classifies a plain HTTP 429 as a retryable rate limit', () => {
    const error = classify({
      status: 429,
      headers: { 'retry-after': '2' },
      body: '{"error":{"message":"Too Many Requests","status":"RESOURCE_EXHAUSTED"}}',
    });
    expect(error.kind).toBe('rate_limit');
    expect(error.retryable).toBe(true);
    expect(error.status).toBe(429);
    expect(error.retryAfterMs).toBe(2_000);
  });

  it('reads a Google RetryInfo delay', () => {
    const error = classify({
      status: 429,
      data: {
        code: 429,
        message: 'Resource exhausted',
        status: 'RESOURCE_EXHAUSTED',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.RetryInfo',
            retryDelay: '12.5s',
          },
        ],
      },
    });
    expect(error.kind).toBe('rate_limit');
    expect(error.retryAfterMs).toBe(12_500);
  });

  it('separates quota exhaustion from a retryable throttle', () => {
    const error = classify({
      status: 429,
      data: {
        code: 429,
        message: 'You exceeded your current quota',
        status: 'RESOURCE_EXHAUSTED',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaMetric: 'generate_content_free_tier_requests' }],
          },
        ],
      },
    });
    expect(error.kind).toBe('quota');
    expect(error.retryable).toBe(false);
  });

  it('classifies 402 and insufficient_quota as terminal quota errors', () => {
    expect(classify({ status: 402, body: 'payment required' }).kind).toBe('quota');
    expect(
      classify({
        status: 429,
        data: { error: { code: 'insufficient_quota', message: 'no quota' } },
      }).kind,
    ).toBe('quota');
  });

  it('classifies auth, context overflow, content policy, server, and invalid requests', () => {
    expect(classify({ status: 401, body: 'invalid api key' }).kind).toBe('auth');
    expect(
      classify({ status: 400, body: 'Requested token count exceeds the maximum context length of 131072 tokens.' }).kind,
    ).toBe('context_overflow');
    expect(
      classify({ status: 400, data: { error: { code: 'content_policy_violation' } } }).kind,
    ).toBe('content_policy');
    expect(classify({ status: 503, body: 'service unavailable' }).kind).toBe('server');
    expect(classify({ status: 400, body: 'unknown parameter foo' }).kind).toBe('invalid_request');
  });

  it('classifies network failures from a cause chain', () => {
    const cause = Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' });
    const error = classify({ cause });
    expect(error.kind).toBe('network');
    expect(error.retryable).toBe(true);
  });

  it('keeps unrecognized failures retryable but bounded by the caller', () => {
    const error = classify({ message: 'something odd happened' });
    expect(error.kind).toBe('unknown');
    expect(error.retryable).toBe(true);
  });

  it('parses retry headers and durations', () => {
    expect(parseRetryAfter('3')).toBe(3_000);
    expect(parseRetryAfter('not-a-date')).toBeUndefined();
    expect(retryAfterFromHeaders({ 'retry-after-ms': '250' })).toBe(250);
    expect(parseRetryDelay('1m30s')).toBe(90_000);
    expect(parseRetryDelay('250ms')).toBe(250);
  });

  it('adds an actionable hint for terminal failures', () => {
    const error = classify({ status: 401, body: 'bad key' });
    expect(describeFailure(error)).toContain('Update the key with /models');
  });
});
