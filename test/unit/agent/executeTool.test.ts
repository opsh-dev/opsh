import { describe, expect, it, vi } from 'vitest';
import { executeTool } from '../../../src/agent/tools.js';
import type { AgentRuntime } from '../../../src/agent/runtime.js';
import type { RunTaskOptions } from '../../../src/agent/types.js';
import type { TaskRecord } from '../../../src/core/types.js';
import type { LLMToolUseBlock } from '../../../src/llm/types.js';
import { Redactor } from '../../../src/safety/redaction.js';
import type { ToolResult } from '../../../src/tools/executor/types.js';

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

function run(): RunTaskOptions {
  return { prompt: 'check', targetExpression: 'web-01', targetHosts: ['web-01'] };
}

function call(name: string, input: Record<string, unknown>): LLMToolUseBlock {
  return { type: 'tool_use', id: 'call-1', name, input };
}

function runtime(readOnly = false): {
  runtime: AgentRuntime;
  runCommand: ReturnType<typeof vi.fn>;
} {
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
      options: { executor: { runCommand, updateTodo, emit: vi.fn() }, redactor: new Redactor() },
    } as unknown as AgentRuntime,
    runCommand,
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
