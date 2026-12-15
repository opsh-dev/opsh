import { describe, expect, it } from 'vitest';
import { runToolTurn } from '../../../src/agent/toolTurn.js';
import { ActivityRecorder } from '../../../src/agent/activity.js';
import { Redactor } from '../../../src/safety/redaction.js';
import type { AgentRuntime } from '../../../src/agent/runtime.js';
import type { AgentEvent } from '../../../src/agent/types.js';
import type { RunTaskOptions } from '../../../src/agent/types.js';
import type { TaskRecord } from '../../../src/core/types.js';
import type { LLMToolUseBlock } from '../../../src/llm/types.js';
import type { ToolResult } from '../../../src/tools/executor/types.js';

function task(targetHosts: string[] = ['web-01', 'web-02']): TaskRecord {
  return {
    id: 'task-1',
    prompt: 'check disk',
    targetExpression: 'web',
    targetHosts,
    startedAt: new Date().toISOString(),
    commandResults: [],
    toolCalls: [],
    iterations: 1,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'running',
  };
}

function run(targetHosts: string[] = ['web-01', 'web-02']): RunTaskOptions {
  return { prompt: 'check disk', targetExpression: 'web', targetHosts };
}

function use(name: string, input: Record<string, unknown>, id: string): LLMToolUseBlock {
  return { type: 'tool_use', id, name, input };
}

function ok(name: string, extra: Partial<ToolResult> = {}): ToolResult {
  return { tool: name, ok: true, summary: `${name} ok`, results: [], ...extra };
}

function runtime(
  execute: (toolUse: LLMToolUseBlock, planApproved?: boolean) => ToolResult | Promise<ToolResult>,
  options: { planFirst?: boolean } = {},
): { runtime: AgentRuntime; events: AgentEvent[] } {
  const events: AgentEvent[] = [];
  const value = {
    options: {
      redactor: new Redactor(),
      planFirst: options.planFirst ?? true,
      maxToolResultChars: 1_000,
      executor: { options: { config: { concurrency: 4 } } },
    },
    emit: (event: AgentEvent) => events.push(event),
    executeTool: (
      toolUse: LLMToolUseBlock,
      _task: TaskRecord,
      _targetSet: Set<string>,
      _run: RunTaskOptions,
      signal: AbortSignal,
      planApproved?: boolean,
    ) => {
      if (signal.aborted) {
        return {
          tool: toolUse.name,
          ok: false,
          summary: 'Cancelled by operator before execution.',
          results: [],
        };
      }
      return execute(toolUse, planApproved);
    },
  } as unknown as AgentRuntime;
  return { runtime: value, events };
}

describe('runToolTurn', () => {
  it('forwards plan approval and records blocked results', async () => {
    const seen: Array<boolean | undefined> = [];
    const { runtime: agentRuntime } = runtime((toolUse, planApproved) => {
      seen.push(planApproved);
      return {
        tool: toolUse.name,
        ok: false,
        summary: 'BLOCKED: a plan is required before running or writing on a multi-host target. Call propose_plan first.',
        results: [],
      };
    });
    const current = task();

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: current,
      toolUses: [use('run_command', { scope: 'remote', command: 'uptime', hosts: ['web-01', 'web-02'] }, 'call-1')],
      targetSet: new Set(['web-01', 'web-02']),
      run: run(),
      signal: new AbortController().signal,
      planApproved: false,
      activity: new ActivityRecorder(),
    });

    expect(seen).toEqual([false]);
    expect(current.toolCalls.map((call) => call.id)).toEqual(['call-1']);
    expect(result.stop).toBe(false);
    expect(result.toolResults[0]).toMatchObject({
      type: 'tool_result',
      is_error: true,
      content: expect.stringContaining('BLOCKED'),
    });
  });

  it('does not gate a local mutation on a multi-host task', async () => {
    const executed: string[] = [];
    const { runtime: agentRuntime } = runtime((toolUse) => {
      executed.push(toolUse.name);
      return ok(toolUse.name);
    });

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: task(),
      toolUses: [use('write_file', { scope: 'local', path: 'notes.txt', content: 'x' }, 'call-1')],
      targetSet: new Set(['web-01', 'web-02']),
      run: run(),
      signal: new AbortController().signal,
      planApproved: false,
      activity: new ActivityRecorder(),
    });

    expect(executed).toEqual(['write_file']);
    expect(result.toolResults).toHaveLength(1);
    expect(result.toolResults[0]).not.toHaveProperty('is_error');
  });

  it('keeps model order when read tools run as a group', async () => {
    const executed: string[] = [];
    const { runtime: agentRuntime } = runtime(async (toolUse) => {
      executed.push(toolUse.name);
      return ok(toolUse.name, { summary: `${toolUse.id} done` });
    });
    const current = task(['web-01']);

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: current,
      toolUses: [
        use('read_file', { scope: 'remote', hosts: ['web-01'], path: '/a' }, 'read-a'),
        use('read_file', { scope: 'remote', hosts: ['web-01'], path: '/b' }, 'read-b'),
        use('run_command', { scope: 'remote', hosts: ['web-01'], command: 'uptime' }, 'cmd'),
      ],
      targetSet: new Set(['web-01']),
      run: run(['web-01']),
      signal: new AbortController().signal,
      planApproved: true,
      activity: new ActivityRecorder(),
    });

    expect(executed).toEqual(['read_file', 'read_file', 'run_command']);
    expect(current.toolCalls.map((call) => call.id)).toEqual(['read-a', 'read-b', 'cmd']);
    expect(result.toolResults.map((entry) => (entry as { tool_use_id: string }).tool_use_id)).toEqual([
      'read-a',
      'read-b',
      'cmd',
    ]);
  });

  it('ends the task when the model summarizes', async () => {
    const { runtime: agentRuntime } = runtime(() =>
      ok('summarize', { summary: 'final report' }),
    );

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: task(['web-01']),
      toolUses: [use('summarize', { findings: 'all good' }, 'call-1')],
      targetSet: new Set(['web-01']),
      run: run(['web-01']),
      signal: new AbortController().signal,
      planApproved: true,
      activity: new ActivityRecorder(),
    });

    expect(result).toMatchObject({ stop: true, finalSummary: 'final report' });
  });

  it('cancels the task and records the plan when the operator rejects it', async () => {
    const { runtime: agentRuntime } = runtime(() =>
      ok('propose_plan', {
        data: { plan: { text: 'restart nginx', status: 'rejected' } },
      }),
    );
    const current = task();

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: current,
      toolUses: [use('propose_plan', { plan: 'restart nginx' }, 'call-1')],
      targetSet: new Set(['web-01', 'web-02']),
      run: run(),
      signal: new AbortController().signal,
      planApproved: false,
      activity: new ActivityRecorder(),
    });

    expect(result.stop).toBe(true);
    expect(current.status).toBe('cancelled');
    expect(current.plan).toMatchObject({ status: 'rejected' });
    expect(current.planHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('lets an approved plan unlock the following mutation', async () => {
    const { runtime: agentRuntime } = runtime(() =>
      ok('propose_plan', {
        data: { plan: { text: 'restart nginx', status: 'approved' } },
      }),
    );

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: task(),
      toolUses: [use('propose_plan', { plan: 'restart nginx' }, 'call-1')],
      targetSet: new Set(['web-01', 'web-02']),
      run: run(),
      signal: new AbortController().signal,
      planApproved: false,
      activity: new ActivityRecorder(),
    });

    expect(result).toMatchObject({ stop: false, planApproved: true });
  });

  it('stops before executing anything when the signal is already aborted', async () => {
    const executed: string[] = [];
    const { runtime: agentRuntime } = runtime((toolUse) => {
      executed.push(toolUse.name);
      return ok(toolUse.name);
    });
    const controller = new AbortController();
    controller.abort();
    const current = task(['web-01']);

    const result = await runToolTurn({
      runtime: agentRuntime,
      task: current,
      toolUses: [use('read_file', { scope: 'remote', hosts: ['web-01'], path: '/a' }, 'call-1')],
      targetSet: new Set(['web-01']),
      run: run(['web-01']),
      signal: controller.signal,
      planApproved: true,
      activity: new ActivityRecorder(),
    });

    expect(executed).toEqual([]);
    expect(result.stop).toBe(true);
    expect(result.toolResults).toHaveLength(1);
    expect(result.toolResults[0]).toMatchObject({
      type: 'tool_result',
      is_error: true,
      content: expect.stringContaining('Cancelled'),
    });
    expect(current.toolCalls.map((call) => call.id)).toEqual(['call-1']);
  });
});
