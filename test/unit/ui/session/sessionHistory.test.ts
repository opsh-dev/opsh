import { describe, expect, it } from 'vitest';
import { buildSessionHistory } from '../../../../src/ui/session/sessionHistory.js';
import type { ConversationContextSnapshot } from '../../../../src/agent/context.js';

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
