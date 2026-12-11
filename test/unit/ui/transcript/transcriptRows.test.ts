import { describe, expect, it } from 'vitest';
import type { AgentTurnState } from '../../../../src/ui/transcript/types.js';
import { buildTranscriptTurns, TranscriptTurnCache } from '../../../../src/ui/transcript/transcriptModel.js';
import { buildTranscriptRows, type TranscriptRow } from '../../../../src/ui/transcript/transcriptRows.js';
import type { TranscriptItem } from '../../../../src/ui/transcript/types.js';

function turn(id: string, answer: string): TranscriptItem[] {
  return [
    { id: `u-${id}`, kind: 'user', text: 'go', at: 1, turnId: id },
    { id: `th-${id}`, kind: 'thinking', text: 'hmm', at: 2, turnId: id },
    { id: `tool-${id}`, kind: 'tool', text: 'read-only: uptime', at: 3, tool: 'run_command', hosts: ['web'], turnId: id },
    {
      id: `h-${id}`,
      kind: 'host-output',
      at: 4,
      host: 'web',
      command: 'uptime',
      stdout: 'up',
      stderr: '',
      status: 'ok',
      exitCode: 0,
      durationMs: 1,
      collapsed: false,
      toolId: `tool-${id}`,
      turnId: id,
    },
    { id: `a-${id}`, kind: 'assistant', text: answer, at: 5, turnId: id },
  ];
}

function state(id: string, expanded = false): AgentTurnState {
  return { id, expanded, startedAt: 1, finishedAt: 10, thoughts: 1, commands: 1, edits: 0, reads: 0, searches: 0 };
}

const kinds = (rows: readonly TranscriptRow[]): string[] => rows.map((row) => row.kind);

describe('transcript rows', () => {
  it('flattens a collapsed turn into prompt, summary, and answer', () => {
    const rows = buildTranscriptRows(buildTranscriptTurns(turn('a', 'ok'), { a: state('a') }), { welcome: true });
    expect(kinds(rows)).toEqual(['welcome', 'prompt', 'summary', 'final']);
    expect(rows.map((row) => row.gap)).toEqual([0, 0, 1, 1]);
  });

  it('gives every expanded step its own row on one continuous rail', () => {
    const rows = buildTranscriptRows(buildTranscriptTurns(turn('a', 'ok'), { a: state('a', true) }));
    expect(kinds(rows)).toEqual(['prompt', 'summary', 'step', 'step', 'final']);
    const steps = rows.filter((row) => row.kind === 'step');
    expect(steps.map((row) => [row.gap, row.first])).toEqual([[1, true], [0, false]]);
  });

  it('only advertises ctrl+o on the newest turn', () => {
    const items = [...turn('a', 'one'), ...turn('b', 'two')];
    const rows = buildTranscriptRows(buildTranscriptTurns(items, { a: state('a'), b: state('b') }));
    const summaries = rows.filter((row) => row.kind === 'summary');
    expect(summaries.map((row) => row.showHint)).toEqual([false, true]);
  });

  it('keeps the gap before a turn that has no prompt', () => {
    const items: TranscriptItem[] = [
      { id: 'n', kind: 'notice', text: 'hi', at: 1 },
      ...turn('a', 'ok').slice(1),
    ];
    const rows = buildTranscriptRows(buildTranscriptTurns(items, { a: state('a') }));
    expect(rows.map((row) => [row.kind, row.gap])).toEqual([['block', 0], ['summary', 2], ['final', 1]]);
  });

  it('keeps row keys unique when another block splits a turn', () => {
    const items = turn('a', 'ok');
    items.splice(3, 0, { id: 'c', kind: 'command', command: '/help', text: 'x', at: 3 });
    const rows = buildTranscriptRows(buildTranscriptTurns(items, { a: state('a') }));
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('re-renders only the streaming row', () => {
    const cache = new TranscriptTurnCache();
    const turns = { a: state('a', true), b: state('b', true) };
    const items = [...turn('a', 'one'), ...turn('b', 'tw')];
    const before = buildTranscriptRows(buildTranscriptTurns(items, turns, cache));

    const next = [...items];
    next[next.length - 1] = { ...(items.at(-1) as Extract<TranscriptItem, { kind: 'assistant' }>), text: 'two' };
    const after = buildTranscriptRows(buildTranscriptTurns(next, turns, cache), { previous: before });

    const changed = after.filter((row, index) => row !== before[index]);
    expect(changed.map((row) => row.key)).toEqual(['b:final']);
  });

  it('rebuilds a turn when its state changes', () => {
    const cache = new TranscriptTurnCache();
    const items = turn('a', 'ok');
    const collapsed = buildTranscriptTurns(items, { a: state('a') }, cache);
    const expanded = buildTranscriptTurns(items, { a: state('a', true) }, cache);
    expect(collapsed[0]).toMatchObject({ expanded: false });
    expect(expanded[0]).toMatchObject({ expanded: true });
  });
});
