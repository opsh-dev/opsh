import { describe, expect, it, vi } from 'vitest';
import { executeTool } from '../../../src/agent/tools.js';
import type { AgentRuntime } from '../../../src/agent/runtime.js';
import type { RunTaskOptions } from '../../../src/agent/types.js';
import type { TaskRecord } from '../../../src/core/types.js';
import type { LLMToolUseBlock } from '../../../src/llm/types.js';
import { Redactor } from '../../../src/safety/redaction.js';
import type { ToolResult } from '../../../src/tools/executor/types.js';
import type { ToolStreamEvent } from '../../../src/tools/executor/types.js';

function task(): TaskRecord {
  return {
    id: 'task-tool',
    prompt: 'check',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    startedAt: new Date().toISOString(),
    commandResults: [],
    toolCalls: [],
    iterations: 1,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'running',
  };
}

function run(targetHosts: string[] = ['web-01']): RunTaskOptions {
  return { prompt: 'check', targetExpression: 'web-01', targetHosts };
}

function call(name: string, input: Record<string, unknown>): LLMToolUseBlock {
  return { type: 'tool_use', id: 'call-1', name, input };
}

function runtime(readOnly = false, planFirst = false): {
  runtime: AgentRuntime;
  runCommand: ReturnType<typeof vi.fn>;
  events: ToolStreamEvent[];
} {
  const events: ToolStreamEvent[] = [];
  const classifier = {
    classify: (command: string) => ({
      level: command.startsWith('rm') ? 'destructive' : 'read-only',
    }),
  };
  const runCommand = vi.fn(async (): Promise<ToolResult> => ({
    tool: 'run_command',
    ok: true,
    summary: 'ran',
    results: [],
  }));
  const updateTodo = vi.fn((): ToolResult => ({
    tool: 'update_todo',
    ok: true,
    summary: 'updated',
    results: [],
  }));
  return {
    runtime: {
      readOnly,
      options: {
        planFirst,
        executor: {
          options: { classifier },
          runCommand,
          updateTodo,
          emit: (event: ToolStreamEvent) => events.push(event),
        },
        redactor: new Redactor(),
      },
    } as unknown as AgentRuntime,
    runCommand,
    events,
  };
}

describe('executeTool validation', () => {
  it('rejects invalid arguments without dispatching', async () => {
    const { runtime: agentRuntime, runCommand } = runtime();
    const result = await executeTool(
      agentRuntime,
      call('run_command', { hosts: ['web-01'] }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Invalid arguments for tool "run_command"');
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('records a todo list on the task', async () => {
    const { runtime: agentRuntime } = runtime();
    const current = task();
    const result = await executeTool(
      agentRuntime,
      call('update_todo', { todos: [{ content: 'check disk', status: 'in_progress' }] }),
      current,
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result.ok).toBe(true);
    expect(current.todos).toEqual([{ content: 'check disk', status: 'in_progress' }]);
  });

  it('redacts the provided arguments in a repair message', async () => {
    const { runtime: agentRuntime } = runtime();
    const result = await executeTool(
      agentRuntime,
      call('run_command', { hosts: ['web-01'], command: 'uptime', password: 'hunter2' }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).not.toContain('hunter2');
  });

  it('dispatches valid arguments and preserves the omitted-scope fallback', async () => {
    const { runtime: agentRuntime, runCommand } = runtime();
    const result = await executeTool(
      agentRuntime,
      call('run_command', { hosts: ['web-01'], command: 'uptime' }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result.ok).toBe(true);
    expect(runCommand).toHaveBeenCalledOnce();
  });

  it('blocks a mutating tool before validation in plan mode', async () => {
    const { runtime: agentRuntime } = runtime(true);
    const result = await executeTool(
      agentRuntime,
      call('write_file', { hosts: ['web-01'], path: '/tmp/x', content: 'x' }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('plan mode');
  });
});


describe('executeTool lifecycle', () => {
  it('settles validation failures with a visible start and result', async () => {
    const { runtime: agentRuntime, events } = runtime();
    const result = await executeTool(
      agentRuntime,
      call('run_command', { hosts: ['web-01'] }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    expect(events.map((event) => event.type)).toEqual(['tool-start', 'tool-result']);
    expect(events[0]).toMatchObject({
      type: 'tool-start',
      callId: 'call-1',
      name: 'run_command',
      hosts: ['web-01'],
    });
    expect(events[1]).toMatchObject({
      type: 'tool-result',
      callId: 'call-1',
      name: 'run_command',
      result: { ok: false },
    });
  });

  it('settles unknown tools and plan-mode blocks', async () => {
    const unknown = runtime();
    await executeTool(
      unknown.runtime,
      call('missing_tool', {}),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(unknown.events.map((event) => event.type)).toEqual(['tool-start', 'tool-result']);

    const planned = runtime(true);
    const blocked = await executeTool(
      planned.runtime,
      call('write_file', { hosts: ['web-01'], path: '/tmp/x', content: 'x' }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(blocked.ok).toBe(false);
    expect(planned.events.map((event) => event.type)).toEqual(['tool-start', 'tool-result']);
  });

  it('settles the multi-host plan gate without dispatching', async () => {
    const { runtime: agentRuntime, runCommand, events } = runtime(false, true);
    const result = await executeTool(
      agentRuntime,
      call('run_command', { scope: 'remote', hosts: ['web-01', 'web-02'], command: 'uptime' }),
      task(),
      new Set(['web-01', 'web-02']),
      run(['web-01', 'web-02']),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ ok: false, summary: expect.stringContaining('plan is required') });
    expect(runCommand).not.toHaveBeenCalled();
    expect(events.map((event) => event.type)).toEqual(['tool-start', 'tool-result']);

    const approved = await executeTool(
      agentRuntime,
      call('run_command', { scope: 'remote', hosts: ['web-01', 'web-02'], command: 'uptime' }),
      task(),
      new Set(['web-01', 'web-02']),
      run(['web-01', 'web-02']),
      new AbortController().signal,
      true,
    );
    expect(approved.ok).toBe(true);
    expect(runCommand).toHaveBeenCalledOnce();
  });

  it('turns a thrown handler into a settled error result', async () => {
    const { runtime: agentRuntime, runCommand, events } = runtime();
    runCommand.mockRejectedValueOnce(new Error('ssh exploded with hunter2'));
    const result = await executeTool(
      agentRuntime,
      call('run_command', { scope: 'local', command: 'uptime' }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ ok: false, summary: 'ssh exploded with hunter2' });
    expect(events.map((event) => event.type)).toEqual(['tool-start', 'tool-result']);
    expect(events[1]).toMatchObject({
      type: 'tool-result',
      result: { ok: false },
    });
  });

  it('carries structured risk and detail through the event and result', async () => {
    const { runtime: agentRuntime, events } = runtime();
    const result = await executeTool(
      agentRuntime,
      call('read_file', { scope: 'local', path: 'a.txt' }),
      task(),
      new Set(['web-01']),
      run(),
      new AbortController().signal,
    );
    expect(events[0]).toMatchObject({
      type: 'tool-start',
      summary: 'read-only: read a.txt',
      hosts: ['local'],
      risk: 'read-only',
      detail: 'a.txt',
    });
    expect(result).toMatchObject({ risk: 'read-only', detail: 'a.txt', hosts: ['local'] });
    expect(events[1]).toMatchObject({
      type: 'tool-result',
      result: { risk: 'read-only', detail: 'a.txt', hosts: ['local'] },
    });
  });
});
