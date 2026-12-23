import { afterEach, describe, expect, it, vi } from 'vitest';
import { HookRegistry } from '../../../src/core/hooks.js';
import type { TaskRecord } from '../../../src/core/types.js';
import type { ApprovalManager } from '../../../src/safety/approval.js';
import type { Redactor } from '../../../src/safety/redaction.js';
import type { TargetRuntime } from '../../../src/core/targetRuntime.js';
import type { ToolExecutor } from '../../../src/tools/executor.js';
import { AgentEngine } from '../../../src/agent/engine.js';
import type { AgentEvent } from '../../../src/agent/types.js';

describe('agent task observer hooks', () => {
  it('emits task start and end events', () => {
    const hooks = new HookRegistry();
    const seen: string[] = [];
    hooks.on('task.started', (event) => seen.push(`start:${event.task.id}`));
    hooks.on('task.ended', (event) => seen.push(`end:${event.task.status}`));
    const engine = new AgentEngine({
      executor: { setEventHandlers: () => {} } as unknown as ToolExecutor,
      approvals: {} as ApprovalManager,
      redactor: {} as Redactor,
      targets: {} as TargetRuntime,
      maxToolIterations: 0,
      maxTokens: 1,
      temperature: 0,
      maxCostUsd: 0,
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      cacheReadCostPerMTok: 0,
      cacheWriteCostPerMTok: 0,
      tasksDir: '',
      hooks,
    });
    const task = {
      id: 'task-hook',
      status: 'completed',
    } as TaskRecord;
    engine.emit({ type: 'task-start', task });
    engine.emit({ type: 'task-end', task });
    expect(seen).toEqual(['start:task-hook', 'end:completed']);
  });
});

describe('waiting for the operator', () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    vi.useFakeTimers({ now: 0 });
    const events: AgentEvent[] = [];
    const engine = new AgentEngine({
      executor: { setEventHandlers: () => {} } as unknown as ToolExecutor,
      approvals: { resetTask: () => {}, getMode: () => 'build' } as unknown as ApprovalManager,
      redactor: { redact: (text: string) => text, redactObject: (value: unknown) => value } as unknown as Redactor,
      targets: {} as TargetRuntime,
      maxToolIterations: 0,
      maxTokens: 1,
      temperature: 0,
      maxCostUsd: 0,
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      cacheReadCostPerMTok: 0,
      cacheWriteCostPerMTok: 0,
      tasksDir: '/dev/null/tasks',
      onEvent: (event) => events.push(event),
    });
    const task = {
      id: 'task-wait',
      prompt: 'p',
      targetExpression: '',
      targetHosts: [],
      startedAt: new Date(0).toISOString(),
      status: 'running',
      commandResults: [],
      toolCalls: [],
      iterations: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    } as TaskRecord;
    engine.currentTask = task;
    const answer = (ms: number) => engine.waitForOperator(() => new Promise<void>((done) => setTimeout(done, ms)));
    return { engine, task, events, answer };
  }

  it('counts overlapping prompts once and keeps failures', async () => {
    const { engine, task, events, answer } = setup();
    const both = Promise.all([answer(3_000), answer(5_000)]);
    await vi.advanceTimersByTimeAsync(5_000);
    await both;
    expect(task.waitedMs).toBe(5_000);
    expect(events).toEqual([
      { type: 'waiting', since: 0, waitedMs: 0 },
      { type: 'waiting', waitedMs: 5_000 },
    ]);
    await expect(engine.waitForOperator(() => Promise.reject(new Error('cancelled')))).rejects.toThrow('cancelled');
    expect(events.at(-1)).toEqual({ type: 'waiting', waitedMs: 5_000 });
  });

  it('closes an open wait when the task ends and saves it with the turn', async () => {
    const { engine, task, answer } = setup();
    const open = answer(10_000);
    await vi.advanceTimersByTimeAsync(4_000);
    await engine.finish(task, new AbortController().signal, undefined, () => {});
    expect(task.waitedMs).toBe(4_000);
    expect(engine.contextSnapshot().turns.at(-1)?.waitedMs).toBe(4_000);
    await vi.advanceTimersByTimeAsync(6_000);
    await open;
    expect(task.waitedMs).toBe(4_000);
  });
});
