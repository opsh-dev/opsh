import { describe, expect, it } from 'vitest';
import { buildSessionHistory } from '../../../src/ui/sessionHistory.js';
import type { ConversationContextSnapshot } from '../../../src/agent/context.js';

function nextIds(): () => string {
  let index = 0;
  return () => `id-${++index}`;
}

describe('session history', () => {
  it('replays prompts, plans, actions, and summaries in order', () => {
    const context: ConversationContextSnapshot = {
      summary: 'Older work was condensed.',
      turns: [
        {
          prompt: 'check disk',
          mode: 'plan',
          plan: '1. Run df -h.',
          planStatus: 'approved',
          summary: 'Disk is 80% full.',
          status: 'completed',
          actions: [
            {
              tool: 'run_command',
              summary: 'read-only: df -h',
              outcomes: ['web-01: ok exit 0'],
            },
          ],
          at: '2026-11-26T10:00:00.000Z',
        },
        {
          prompt: 'check memory',
          mode: 'build',
          summary: 'Memory is fine.',
          status: 'running',
          actions: [],
          at: '2026-11-26T10:05:00.000Z',
        },
      ],
    };

    const items = buildSessionHistory(context, nextIds());

    expect(items.map((item) => item.kind)).toEqual([
      'report',
      'user',
      'plan',
      'notice',
      'summary',
      'user',
      'summary',
    ]);
    expect(items[0]).toMatchObject({ kind: 'report', title: 'Earlier context' });
    expect(items[1]).toMatchObject({ kind: 'user', text: 'check disk', mode: 'plan' });
    expect(items[2]).toMatchObject({ kind: 'plan', status: 'approved' });
    expect(items[3]).toMatchObject({
      kind: 'notice',
      text: 'run_command: read-only: df -h\nweb-01: ok exit 0',
    });
    expect(items[5]).toMatchObject({ kind: 'user', text: 'check memory', mode: 'build' });
    expect(items[6]).toMatchObject({ kind: 'summary', status: 'cancelled' });
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
  });

  it('returns an empty transcript for an empty context', () => {
    expect(buildSessionHistory({ summary: '', turns: [] }, nextIds())).toEqual([]);
  });

  it('keeps a synthetic timestamp for malformed turn times', () => {
    const items = buildSessionHistory(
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
