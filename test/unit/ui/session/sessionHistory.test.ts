import { describe, expect, it } from 'vitest';
import { buildSessionHistory } from '../../../../src/ui/session/sessionHistory.js';
import { contextTurnFromTask, type ConversationContextSnapshot } from '../../../../src/agent/context.js';
import type { TaskRecord } from '../../../../src/core/types.js';
import { Redactor } from '../../../../src/safety/redaction.js';
import { UIStore } from '../../../../src/ui/store.js';
import { TranscriptStream } from '../../../../src/ui/transcript/transcriptStream.js';
import type { TranscriptItem } from '../../../../src/ui/transcript/types.js';

function nextIds(): () => string {
  let index = 0;
  return () => `id-${++index}`;
}

describe('session history', () => {
  it('replays prompts, plans, tools, reasoning, and summaries in order', () => {
    const context: ConversationContextSnapshot = {
      summary: 'Older work was condensed.',
      turns: [
        {
          id: 'turn-one',
          prompt: 'check disk',
          mentions: [{ path: 'scripts/deploy.sh', type: 'file' }],
          mode: 'plan',
          steps: [
            { kind: 'thinking', text: 'Checked the disk first.', durationMs: 800 },
            { kind: 'thinking', text: 'Confirmed the usage.', durationMs: 1200 },
            { kind: 'tool', action: 0 },
            { kind: 'assistant', text: 'Disk usage needs attention.' },
          ],
          plan: '1. Run df -h.',
          planStatus: 'approved',
          summary: 'Disk is 80% full.',
          status: 'completed',
          actions: [
            {
              tool: 'run_command',
              summary: '1 host(s): 1 ok, 0 failed, 0 skipped',
              command: 'df -h',
              outcomes: ['web-01: ok exit 0'],
              output: '[web-01]\n/dev/sda1 80% /',
              results: [
                {
                  host: 'web-01',
                  status: 'ok',
                  exitCode: 0,
                  durationMs: 120,
                  stdout: '/dev/sda1 80% /',
                },
              ],
            },
          ],
          startedAt: '2026-11-26T09:59:52.000Z',
          at: '2026-11-26T10:00:00.000Z',
        },
        {
          prompt: 'check memory',
          mentions: [{ path: 'scripts', type: 'directory' }],
          mode: 'build',
          summary: 'Memory is fine.',
          status: 'running',
          actions: [],
          at: '2026-11-26T10:05:00.000Z',
        },
      ],
    };

    const { items, turns } = buildSessionHistory(context, nextIds());

    expect(items.map((item) => item.kind)).toEqual([
      'report',
      'user',
      'thinking',
      'thinking',
      'plan',
      'tool',
      'host-output',
      'assistant',
      'summary',
      'user',
      'summary',
    ]);
    expect(items[0]).toMatchObject({ kind: 'report', title: 'Earlier context' });
    expect(items[1]).toMatchObject({
      kind: 'user',
      text: 'check disk',
      sessionTurnId: 'turn-one',
      mode: 'plan',
      mentions: [{ path: 'scripts/deploy.sh', type: 'file' }],
    });
    expect(items[2]).toMatchObject({
      kind: 'thinking',
      text: 'Checked the disk first.',
      durationMs: 800,
    });
    expect(items[3]).toMatchObject({
      kind: 'thinking',
      text: 'Confirmed the usage.',
      durationMs: 1200,
    });
    expect(items[4]).toMatchObject({ kind: 'plan', status: 'approved' });
    expect(items[5]).toMatchObject({
      kind: 'tool',
      tool: 'run_command',
      text: 'df -h',
      hosts: ['web-01'],
    });
    expect(items[6]).toMatchObject({
      kind: 'host-output',
      host: 'web-01',
      command: 'df -h',
      status: 'ok',
      exitCode: 0,
      durationMs: 120,
      stdout: '/dev/sda1 80% /',
    });
    expect(items[7]).toMatchObject({ kind: 'assistant', text: 'Disk usage needs attention.' });
    expect(items[9]).toMatchObject({
      kind: 'user',
      text: 'check memory',
      mode: 'build',
      mentions: [{ path: 'scripts', type: 'directory' }],
    });
    expect(items[10]).toMatchObject({ kind: 'summary', status: 'cancelled' });
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);

    const firstTurnId = items[1]!.id;
    expect(turns[firstTurnId]).toMatchObject({
      expanded: false,
      startedAt: Date.parse('2026-11-26T09:59:52.000Z'),
      finishedAt: Date.parse('2026-11-26T10:00:00.000Z'),
    });
    expect(Object.keys(turns)).toHaveLength(2);
  });

  it('restores shell, read, and edit details with their output', () => {
    const context: ConversationContextSnapshot = {
      summary: '',
      turns: [
        {
          prompt: 'inspect and edit',
          steps: [
            { kind: 'tool', action: 0 },
            { kind: 'tool', action: 1 },
            { kind: 'tool', action: 2 },
          ],
          summary: 'Done.',
          status: 'completed',
          actions: [
            {
              tool: 'run_command',
              summary: '1 host(s): 1 ok, 0 failed, 0 skipped',
              label: 'read-only: df -h',
              command: 'df -h',
              outcomes: ['web-01: ok exit 0'],
              results: [
                {
                  host: 'web-01',
                  status: 'ok',
                  exitCode: 0,
                  durationMs: 12,
                  stdout: 'Filesystem 80%',
                },
              ],
            },
            {
              tool: 'read_file',
              summary: 'Read /etc/hosts on 1/1 hosts',
              label: 'read /etc/hosts',
              outcomes: ['web-01: ok exit 0'],
              results: [
                {
                  host: 'web-01',
                  status: 'ok',
                  exitCode: 0,
                  durationMs: 4,
                  stdout: '127.0.0.1 localhost',
                },
              ],
            },
            {
              tool: 'write_file',
              summary: 'Wrote /tmp/file.txt on 1/1 hosts',
              label: 'write /tmp/file.txt',
              outcomes: ['web-01: ok exit 0'],
              results: [
                {
                  host: 'web-01',
                  status: 'ok',
                  exitCode: 0,
                  durationMs: 8,
                  stdout: 'Wrote 340 bytes to /tmp/file.txt',
                  diff: '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new',
                },
              ],
            },
          ],
          startedAt: '2026-11-26T09:00:00.000Z',
          at: '2026-11-26T09:00:02.000Z',
        },
      ],
    };

    const { items } = buildSessionHistory(context, nextIds());
    const tools = items.filter((item) => item.kind === 'tool');
    const outputs = items.filter((item) => item.kind === 'host-output');

    expect(tools.map((item) => item.text)).toEqual([
      'read-only: df -h',
      'read /etc/hosts',
      'write /tmp/file.txt',
    ]);
    expect(outputs.map((item) => item.stdout)).toEqual([
      'Filesystem 80%',
      '127.0.0.1 localhost',
      'Wrote 340 bytes to /tmp/file.txt',
    ]);
    expect(outputs.every((item) => item.collapsed === false)).toBe(true);
    expect(outputs[2]?.diff).toContain('+new');
  });

  it('keeps result status and longer output for restored tool blocks', () => {
    const output = 'line\n'.repeat(200);
    const { items } = buildSessionHistory(
      {
        summary: '',
        turns: [
          {
            prompt: 'read a log',
            steps: [{ kind: 'tool', action: 0 }],
            summary: 'Done.',
            status: 'completed',
            actions: [
              {
                tool: 'read_file',
                ok: false,
                label: 'read /var/log/app.log',
                summary: 'Read failed',
                outcomes: ['web-01: failed exit 1'],
                results: [
                  {
                    host: 'web-01',
                    status: 'failed',
                    exitCode: 1,
                    durationMs: 9,
                    stdout: output,
                  },
                ],
              },
            ],
            at: '2026-11-26T09:00:02.000Z',
          },
        ],
      },
      nextIds(),
    );
    const tool = items.find((item) => item.kind === 'tool');
    const host = items.find((item) => item.kind === 'host-output');
    expect(tool).toMatchObject({
      kind: 'tool',
      ok: false,
      state: 'failed',
      text: 'read /var/log/app.log',
    });
    expect(host).toMatchObject({ kind: 'host-output', status: 'failed', exitCode: 1 });
    expect(host?.kind === 'host-output' ? host.stdout : '').toBe(output);
  });

  it('restores structured risk/detail and failed no-output notices', () => {
    const { items } = buildSessionHistory(
      {
        summary: '',
        turns: [
          {
            prompt: 'edit',
            steps: [{ kind: 'tool', action: 0 }, { kind: 'tool', action: 1 }],
            summary: 'Done.',
            status: 'completed',
            actions: [
              {
                tool: 'write_file',
                ok: true,
                risk: 'modifying',
                detail: '/etc/app.conf',
                label: 'modifying: write /etc/app.conf',
                summary: 'Wrote /etc/app.conf',
                outcomes: ['web-01: ok exit 0'],
                results: [
                  { host: 'web-01', status: 'ok', exitCode: 0, durationMs: 5, diff: '--- a\n+++ b' },
                ],
              },
              {
                tool: 'run_command',
                ok: false,
                risk: 'modifying',
                detail: 'uptime',
                label: 'modifying: uptime',
                summary: 'Invalid arguments for tool "run_command"\n- path: missing',
                outcomes: [],
              },
            ],
            at: '2026-11-26T09:00:02.000Z',
          },
        ],
      },
      nextIds(),
    );
    const tools = items.filter((item) => item.kind === 'tool');
    expect(tools[0]).toMatchObject({
      tool: 'write_file',
      state: 'ok',
      risk: 'modifying',
      detail: '/etc/app.conf',
    });
    expect(tools[1]).toMatchObject({
      tool: 'run_command',
      state: 'failed',
      risk: 'modifying',
      detail: 'uptime',
    });
    expect(items.find((item) => item.kind === 'notice')).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('Invalid arguments for tool "run_command"'),
    });
  });

  it('returns an empty transcript for an empty context', () => {
    expect(buildSessionHistory({ summary: '', turns: [] }, nextIds())).toEqual({
      items: [],
      turns: {},
    });
  });

  it('keeps a synthetic timestamp for malformed turn times', () => {
    const { items } = buildSessionHistory(
      {
        summary: '',
        turns: [
          {
            prompt: 'check',
            summary: 'done',
            status: 'completed',
            actions: [],
            at: 'not-a-date',
          },
        ],
      },
      nextIds(),
    );
    expect(Number.isFinite(items[0]?.at)).toBe(true);
  });
});


describe('live and restored tool calls', () => {
  it('produces the same tool, output, and notice items', () => {
    const task: TaskRecord = {
      id: 'task-equiv',
      prompt: 'check',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      startedAt: '2026-11-26T09:00:00.000Z',
      endedAt: '2026-11-26T09:00:01.000Z',
      mode: 'build',
      commandResults: [],
      toolCalls: [
        {
          id: 'call-1',
          name: 'read_file',
          input: { scope: 'local', path: 'a.txt' },
          result: {
            tool: 'read_file',
            ok: true,
            summary: 'Read a.txt',
            risk: 'read-only',
            detail: 'a.txt',
            hosts: ['local'],
            results: [
              {
                host: 'local',
                status: 'ok',
                exitCode: 0,
                durationMs: 5,
                stdout: 'hello',
                stderr: '',
              },
            ],
          },
        },
        {
          id: 'call-2',
          name: 'run_command',
          input: { scope: 'local', command: 'false' },
          result: {
            tool: 'run_command',
            ok: false,
            summary: 'Invalid arguments for tool "run_command"\n- path: missing',
            risk: 'modifying',
            detail: 'false',
            hosts: ['local'],
            results: [],
          },
        },
        {
          id: 'call-3',
          name: 'job_wait',
          input: { id: 'run_demo' },
          result: {
            tool: 'job_wait',
            ok: true,
            summary: 'Job run_demo ended: exited exit=0',
            detail: 'run_demo',
            results: [
              {
                host: 'web-01',
                status: 'ok',
                exitCode: 0,
                durationMs: 10,
                stdout: 'done',
                stderr: '',
              },
            ],
          },
        },
      ],
      activity: [
        { kind: 'tool', callId: 'call-1', label: 'read-only: read a.txt' },
        { kind: 'tool', callId: 'call-2', label: 'modifying: false' },
        { kind: 'tool', callId: 'call-3', label: 'run_demo' },
      ],
      summary: 'Done.',
      iterations: 1,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      status: 'completed',
    };
    const store = new UIStore();
    const stream = new TranscriptStream({
      getState: () => store.getSnapshot(),
      update: (patch) => store.update(patch),
      addTranscript: (item) => store.addTranscript(item),
      nextTranscriptId: () => store.nextTranscriptId(),
      notice: (text, tone) => store.notice(text, tone),
      error: (text) => store.error(text),
    });
    stream.handleAgentEvent({ type: 'task-start', task } as never);
    const labels = new Map<string, string>();
    for (const step of task.activity ?? []) {
      if (step.kind === 'tool' && step.label) labels.set(step.callId, step.label);
    }
    for (const call of task.toolCalls) {
      const result = call.result as {
        ok: boolean;
        risk?: string;
        detail?: string;
        hosts?: string[];
        results: Array<{ host: string }>;
      };
      const summary = labels.get(call.id) ?? result.detail ?? call.name;
      stream.handleAgentEvent({
        type: 'tool-event',
        event: {
          type: 'tool-start',
          callId: call.id,
          name: call.name,
          summary,
          hosts: result.hosts ?? [],
          ...(result.risk ? { risk: result.risk } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
        },
      } as never);
      stream.handleAgentEvent({
        type: 'tool-event',
        event: { type: 'tool-result', callId: call.id, name: call.name, result: call.result },
      } as never);
    }

    const turn = contextTurnFromTask(task, new Redactor(), 'build');
    const restored = buildSessionHistory({ summary: '', turns: [turn] }, nextIds());

    const normalize = (items: TranscriptItem[]) =>
      items
        .flatMap((item) => {
          if (item.kind === 'tool') {
            return [{
              kind: item.kind,
              tool: item.tool,
              text: item.text,
              risk: item.risk,
              detail: item.detail,
              hosts: item.hosts,
              state: item.state,
              ok: item.ok,
            }];
          }
          if (item.kind === 'host-output') {
            return [{
              kind: item.kind,
              host: item.host,
              command: item.command,
              status: item.status,
              exitCode: item.exitCode,
              durationMs: item.durationMs,
              stdout: item.stdout,
              stderr: item.stderr,
            }];
          }
          if (item.kind === 'notice') {
            return [{ kind: item.kind, text: item.text, tone: item.tone }];
          }
          return [];
        });

    expect(normalize(store.getSnapshot().transcript)).toEqual(normalize(restored.items));
  });
});

describe('session history terminal safety', () => {
  it('rebuilds a stored session without terminal control sequences', () => {
    const context: ConversationContextSnapshot = {
      summary: '',
      turns: [
        {
          prompt: 'check',
          steps: [{ kind: 'assistant', text: 'ok\x1b]0;pwned\x07' }],
          summary: 'done\x1b[2J',
          status: 'completed',
          actions: [],
        },
      ],
    };
    const { items } = buildSessionHistory(context, nextIds());
    const shown = JSON.stringify(items);
    expect(shown).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    expect(shown).toContain('ok␛]0;pwned␇');
    expect(context.turns[0]!.summary).toBe('done\x1b[2J');
  });
});
