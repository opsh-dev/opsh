import { describe, expect, it } from 'vitest';
import type { TaskRecord } from '../../../src/core/types.js';
import { ConversationContext, type ContextTurn } from '../../../src/agent/context.js';
import { Redactor } from '../../../src/safety/redaction.js';

function task(patch: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-1',
    prompt: 'check disk',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    startedAt: '2026-11-19T00:00:00.000Z',
    endedAt: '2026-11-19T00:00:01.000Z',
    commandResults: [],
    toolCalls: [],
    summary: 'Disk is 80% full.',
    iterations: 1,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'completed',
    ...patch,
  };
}

function taskTurn(prompt: string, id: string, parentId: string | null): ContextTurn {
  return {
    id,
    parentId,
    prompt,
    summary: `${prompt} done`,
    status: 'completed',
    actions: [],
    at: '2026-11-19T00:00:00.000Z',
  };
}

describe('conversation context', () => {
  it('keeps the prompt, plan, summary, tool outcomes, and bounded output', () => {
    const context = new ConversationContext();
    context.record(
      task({
        mentions: [{ path: 'scripts/deploy.sh', type: 'file' }],
        activity: [
          { kind: 'thinking', text: 'Because the disk filled up.', durationMs: 1500 },
          { kind: 'thinking', text: 'Confirmed the filesystem.', durationMs: 700 },
          { kind: 'tool', callId: 'call-1', label: 'read-only: df -h' },
        ],
        plan: { text: '1. Run df -h on web-01.', status: 'approved' },
        toolCalls: [
          {
            id: 'call-1',
            name: 'run_command',
            input: {},
            result: {
              tool: 'run_command',
              ok: true,
              summary: 'read-only: df -h',
              risk: 'read-only',
              detail: 'df -h',
              results: [
                {
                  host: 'web-01',
                  status: 'ok',
                  exitCode: 0,
                  stdout: '/dev/sda1 80% /',
                },
              ],
            },
          },
        ],
      }),
      new Redactor(),
      'plan',
    );

    const text = JSON.stringify(context.messages());
    expect(text).toContain('check disk');
    expect(text).toContain('Plan (approved)');
    expect(text).toContain('1. Run df -h on web-01.');
    expect(text).toContain('read-only: df -h');
    expect(text).toContain('/dev/sda1 80% /');
    expect(text).toContain('web-01: ok exit 0');
    expect(context.snapshot().turns[0]?.mode).toBe('plan');
    expect(context.snapshot().turns[0]?.mentions).toEqual([
      { path: 'scripts/deploy.sh', type: 'file' },
    ]);
    expect(context.snapshot().turns[0]?.actions[0]).toMatchObject({
      label: 'read-only: df -h',
      risk: 'read-only',
      detail: 'df -h',
    });
    expect(context.snapshot().turns[0]?.steps).toEqual([
      { kind: 'thinking', text: 'Because the disk filled up.', durationMs: 1500 },
      { kind: 'thinking', text: 'Confirmed the filesystem.', durationMs: 700 },
      { kind: 'tool', action: 0 },
    ]);
  });

  it('keeps run_command sudo and timeout for runbook drafts', () => {
    const context = new ConversationContext();
    context.record(
      task({
        toolCalls: [
          {
            id: 'call-1',
            name: 'run_command',
            input: { command: 'systemctl restart nginx', sudo: true, timeout: 20 },
            result: {
              tool: 'run_command',
              ok: true,
              summary: 'ok',
              results: [{ host: 'web-01', status: 'ok', exitCode: 0, stdout: '' }],
            },
          },
        ],
      }),
      new Redactor(),
    );
    expect(context.snapshot().turns[0]?.actions[0]).toMatchObject({
      command: 'systemctl restart nginx',
      sudo: true,
      timeout: 20,
    });
  });

  it('keeps every action for transcript restoration while bounding the model summary', () => {
    const calls = Array.from({ length: 20 }, (_, index) => ({
      id: `call-${index}`,
      name: 'read_file',
      input: { path: `file-${index}.ts` },
      result: {
        tool: 'read_file',
        ok: true,
        summary: `summary-${index}`,
        results: [],
      },
    }));
    const context = new ConversationContext();
    context.record(
      task({
        activity: calls.map((call, index) => ({
          kind: 'tool' as const,
          callId: call.id,
          label: `label-${index}`,
        })),
        toolCalls: calls,
      }),
      new Redactor(),
    );

    const turn = context.snapshot().turns[0]!;
    expect(turn.actions).toHaveLength(20);
    expect(turn.actions[0]?.label).toBe('label-0');
    expect(turn.actions[19]?.label).toBe('label-19');
    expect(turn.steps).toHaveLength(20);
    expect(turn.steps?.[19]).toEqual({ kind: 'tool', action: 19 });

    // The model-facing fallback still uses only the most recent dozen actions.
    const text = JSON.stringify(context.messages());
    expect(text).toContain('summary-19');
    expect(text).not.toContain('summary-0');
  });

  it('uses native turn messages instead of the clipped action projection', () => {
    const context = new ConversationContext();
    context.record(task(), new Redactor(), undefined, [
      { role: 'user', content: [{ type: 'text', text: 'check disk' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'I should run df.', signature: 'sig' },
          {
            type: 'tool_use',
            id: 'call-1',
            name: 'run_command',
            input: { command: 'df -h' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call-1',
            tool_name: 'run_command',
            content: '/dev/sda1 80% /',
          },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'Disk is 80% full.' }] },
    ]);

    const messages = context.messages();
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(JSON.stringify(messages)).toContain('df -h');
    expect(JSON.stringify(messages)).toContain('/dev/sda1 80% /');
    expect(JSON.stringify(messages)).not.toContain('I should run df.');
    const turn = context.snapshot().turns[0]!;
    expect(turn.id).toBe('task-1');
    expect(turn.messages?.[1]?.content.some((block) => block.type === 'thinking')).toBe(false);
  });

  it('drops an orphaned tool call before persisting a turn', () => {
    const context = new ConversationContext();
    context.record(task(), new Redactor(), undefined, [
      { role: 'user', content: [{ type: 'text', text: 'check disk' }] },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call-1', name: 'run_command', input: { command: 'df -h' } },
        ],
      },
    ]);

    const messages = context.snapshot().turns[0]?.messages ?? [];
    expect(JSON.stringify(messages)).not.toContain('call-1');
    expect(messages.map((message) => message.role)).toEqual(['user']);
  });

  it('uses commandResults when a direct task has no tool calls', () => {
    const context = new ConversationContext();
    context.record(
      task({
        prompt: '/run df -h',
        toolCalls: [],
        commandResults: [
          {
            host: 'web-01',
            command: 'df -h',
            risk: 'read-only',
            exitCode: 0,
            stdout: 'Filesystem 80%',
            stderr: '',
            durationMs: 10,
            timedOut: false,
            remoteKilled: false,
            skipped: false,
            startedAt: '2026-11-19T00:00:00.000Z',
            endedAt: '2026-11-19T00:00:01.000Z',
          },
        ],
      }),
      new Redactor(),
    );
    const text = JSON.stringify(context.messages());
    expect(text).toContain('/run df -h');
    expect(text).toContain('Filesystem 80%');
  });

  it('rolls old turns into a summary and keeps only the recent raw turns', () => {
    const context = new ConversationContext();
    for (let index = 0; index < 125; index++) {
      context.record(
        task({
          id: `task-${index}`,
          prompt: `prompt ${index}`,
          summary: `summary ${index}`,
        }),
        new Redactor(),
      );
    }
    const view = context.view();
    expect(view.turns).toHaveLength(100);
    expect(view.summary).toContain('prompt 0');
    expect(view.summary).toContain('prompt 4');
    expect(JSON.stringify(view.messages)).toContain('Context from earlier tasks');
    expect(JSON.stringify(view.messages)).toContain('prompt 0');
  });

  it('keeps the request context within the approximate budget', () => {
    const context = new ConversationContext();
    for (let index = 0; index < 10; index++) {
      context.record(
        task({
          id: `task-${index}`,
          prompt: `prompt ${index}`,
          summary: `${index} `.repeat(5000),
        }),
        new Redactor(),
      );
    }
    const view = context.view();
    expect(view.estimatedTokens).toBeLessThan(15000);
    expect(view.messages.length).toBeGreaterThan(1);
  });

  it('builds context from the selected branch only', () => {
    const context = new ConversationContext();
    context.restore({
      summary: '',
      turns: [
        { ...taskTurn('root', 't1', null) },
        { ...taskTurn('left', 't2', 't1') },
        { ...taskTurn('right', 't3', 't1') },
      ],
      leafId: 't2',
    });

    const text = JSON.stringify(context.messages());
    expect(text).toContain('root');
    expect(text).toContain('left');
    expect(text).not.toContain('right');

    context.record(task({ id: 't4', prompt: 'next step' }), new Redactor());
    expect(context.snapshot().turns.at(-1)?.parentId).toBe('t2');
    expect(context.snapshot().leafId).toBe('t4');
  });

  it('clears turns and summary', () => {
    const context = new ConversationContext();
    context.record(task(), new Redactor());
    expect(context.messages()).not.toEqual([]);
    context.clear();
    expect(context.messages()).toEqual([]);
    expect(context.view().summary).toBe('');
  });

  it('round-trips a snapshot without sharing mutable state', () => {
    const context = new ConversationContext();
    context.record(task(), new Redactor());
    context.record(task({ id: 'task-2', prompt: 'check memory', summary: 'Memory is fine.' }), new Redactor());

    const snapshot = context.snapshot();
    const restored = new ConversationContext();
    restored.restore(snapshot);
    expect(restored.snapshot()).toEqual(snapshot);
    expect(JSON.stringify(restored.messages())).toBe(JSON.stringify(context.messages()));

    snapshot.turns[0]!.prompt = 'changed outside';
    expect(restored.snapshot().turns[0]?.prompt).toBe('check disk');
  });

  it('caps restored turns and summary like live recording', () => {
    const context = new ConversationContext();
    context.record(task(), new Redactor());
    const turn = context.snapshot().turns[0]!;
    const restored = new ConversationContext();
    restored.restore({
      summary: 's'.repeat(20_000),
      turns: Array.from({ length: 130 }, (_, index) => ({ ...turn, prompt: `prompt ${index}` })),
    });

    expect(restored.snapshot().turns).toHaveLength(100);
    expect(restored.snapshot().turns[0]?.prompt).toBe('prompt 30');
    expect(restored.snapshot().summary.length).toBeLessThanOrEqual(8_000);
  });
});
