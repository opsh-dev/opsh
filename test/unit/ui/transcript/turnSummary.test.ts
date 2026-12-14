import { describe, expect, it } from 'vitest';
import type {
  HostOutputItem,
  ToolGroup,
  ToolItem,
  TurnCounts,
} from '../../../../src/ui/transcript/blocks.js';
import {
  countTurnSteps,
  turnSummaryLine,
  turnToolCount,
} from '../../../../src/ui/transcript/turnSummary.js';

let nextId = 0;

function tool(name: string, ok: boolean | undefined = true): ToolItem {
  return {
    id: `tool-${nextId++}`,
    kind: 'tool',
    text: name,
    at: 0,
    tool: name,
    ...(ok !== undefined ? { ok } : {}),
  };
}

function output(status: HostOutputItem['status']): HostOutputItem {
  return {
    id: `host-${nextId++}`,
    kind: 'host-output',
    at: 0,
    host: 'web-01',
    command: 'uptime',
    stdout: '',
    stderr: '',
    status,
    exitCode: status === 'ok' ? 0 : null,
    durationMs: 1,
    collapsed: false,
  };
}

function group(
  name: string,
  ok: boolean | undefined = true,
  outputs: HostOutputItem[] = [],
): ToolGroup {
  return {
    kind: 'tool-group',
    id: `group-${nextId++}`,
    tool: tool(name, ok),
    outputs,
  };
}

describe('turn counts', () => {
  it('counts every catalog tool once, including tools outside the old buckets', () => {
    const names = [
      'run_command',
      'read_file',
      'list_files',
      'read_output',
      'grep',
      'glob',
      'write_file',
      'edit_file',
      'multi_edit',
      'delete_file',
      'move_file',
      'mkdir',
      'upload_file',
      'download_file',
      'webfetch',
      'list_jobs',
      'job_output',
      'job_stop',
      'propose_plan',
      'ask_user',
      'update_todo',
      'summarize',
    ];
    const counts = countTurnSteps(names.map((name) => group(name)));
    expect(counts).toEqual({
      thoughts: 0,
      commands: 1,
      edits: 6,
      reads: 3,
      searches: 2,
      other: 10,
      failed: 0,
      running: 0,
    });
    expect(turnToolCount(counts)).toBe(names.length);
  });

  it('keeps running calls out of the finished buckets', () => {
    const counts = countTurnSteps([
      group('read_file', undefined, [output('running')]),
      group('grep', true, [output('ok')]),
    ]);
    expect(counts).toMatchObject({ reads: 0, searches: 1, running: 1 });
    expect(turnToolCount(counts)).toBe(1);
  });

  it('counts a failed call in its bucket and as failed', () => {
    const counts = countTurnSteps([group('edit_file', true, [output('failed')])]);
    expect(counts).toMatchObject({ edits: 1, failed: 1, running: 0 });
  });

  it('keeps a standalone host result attached to the command bucket', () => {
    const counts = countTurnSteps([output('failed')]);
    expect(counts).toMatchObject({ commands: 1, failed: 1 });
  });

  it('treats an unmarked call as finished once its turn is closed', () => {
    const counts = countTurnSteps([group('read_file', undefined)], { active: false });
    expect(counts).toMatchObject({ reads: 1, running: 0 });
  });
});

describe('turn summary line', () => {
  const counts: TurnCounts = {
    thoughts: 9,
    commands: 2,
    edits: 1,
    reads: 3,
    searches: 4,
    other: 1,
    failed: 1,
    running: 0,
  };

  it('shows the finished work breakdown without thought noise', () => {
    const line = turnSummaryLine({
      counts,
      startedAt: 0,
      finishedAt: 5_000,
      expanded: false,
    });
    expect(line).toContain('2 commands');
    expect(line).toContain('1 edit');
    expect(line).toContain('3 reads');
    expect(line).toContain('4 searches');
    expect(line).toContain('1 tool');
    expect(line).toContain('1 failed');
    expect(line).not.toContain('thought');
  });

  it('folds to a total and then drops the duration at narrow widths', () => {
    const line = turnSummaryLine(
      { counts, startedAt: 0, finishedAt: 5_000, expanded: false },
      { maxWidth: 28 },
    );
    expect(line.length).toBeLessThanOrEqual(28);
    expect(line).toContain('11 tools');
    expect(line).not.toContain('commands');
  });

  it('reports running work while the turn is active', () => {
    const line = turnSummaryLine({
      counts: { ...counts, commands: 0, edits: 0, reads: 0, searches: 0, other: 0, failed: 0, running: 2 },
      startedAt: 0,
      expanded: false,
    });
    expect(line).toContain('2 running');
    expect(line).not.toContain('Thinking');
  });
});
