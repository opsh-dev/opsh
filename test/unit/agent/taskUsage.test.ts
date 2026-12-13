import { describe, expect, it } from 'vitest';
import { recordUsage } from '../../../src/agent/taskUsage.js';
import type { AgentRuntime } from '../../../src/agent/runtime.js';
import type { AgentEvent } from '../../../src/agent/types.js';
import type { TaskRecord } from '../../../src/core/types.js';

function task(): TaskRecord {
  return {
    id: 'task-1',
    prompt: 'check disk',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    startedAt: new Date().toISOString(),
    commandResults: [],
    toolCalls: [],
    iterations: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'running',
  };
}

function runtime(events: AgentEvent[]): AgentRuntime {
  return {
    inputCostPerMTok: 3,
    outputCostPerMTok: 15,
    cacheReadCostPerMTok: 0.3,
    cacheWriteCostPerMTok: 3.75,
    emit: (event: AgentEvent) => events.push(event),
  } as unknown as AgentRuntime;
}

describe('recordUsage', () => {
  it('prices uncached input and output', () => {
    const events: AgentEvent[] = [];
    const current = task();
    recordUsage(runtime(events), current, { inputTokens: 2_000_000, outputTokens: 1_000_000 });
    expect(current.usage.costUsd).toBeCloseTo(21);
    expect(events.at(-1)).toMatchObject({
      type: 'usage',
      inputTokens: 2_000_000,
      outputTokens: 1_000_000,
      contextTokens: 2_000_000,
    });
  });

  it('prices cache reads and writes separately from uncached input', () => {
    const current = task();
    recordUsage(runtime([]), current, {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
    });
    expect(current.usage.costUsd).toBeCloseTo(0.3);
    expect(current.usage.cacheReadTokens).toBe(1_000_000);

    const written = task();
    recordUsage(runtime([]), written, {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheWriteTokens: 1_000_000,
    });
    expect(written.usage.costUsd).toBeCloseTo(3.75);
    expect(written.usage.cacheWriteTokens).toBe(1_000_000);
  });

  it('prefers a provider-reported cost', () => {
    const current = task();
    recordUsage(runtime([]), current, { inputTokens: 1, outputTokens: 1, costUsd: 0.42 });
    expect(current.usage.costUsd).toBe(0.42);
  });

  it('omits prompt-context tokens for a non-primary call', () => {
    const events: AgentEvent[] = [];
    recordUsage(runtime(events), task(), { inputTokens: 500, outputTokens: 10 }, false);
    expect(events.at(-1)).not.toHaveProperty('contextTokens');
  });

  it('can accumulate without emitting', () => {
    const events: AgentEvent[] = [];
    const current = task();
    recordUsage(runtime(events), current, { inputTokens: 100, outputTokens: 10 }, true, false);
    expect(current.usage.inputTokens).toBe(100);
    expect(events).toHaveLength(0);
  });
});
