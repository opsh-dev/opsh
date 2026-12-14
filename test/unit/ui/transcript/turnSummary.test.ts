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
    thoughts: 2,
    commands: 2,
    edits: 1,
    reads: 3,
    searches: 4,
    other: 1,
    failed: 1,
    running: 0,
  };

  it('shows totals and thoughts without status detail when collapsed', () => {
    const line = turnSummaryLine({
      counts,
      startedAt: 0,
      finishedAt: 5_000,
      expanded: false,
    });
    expect(line).toContain('11 tools, 2 thoughts');
    expect(line).not.toContain('failed');
    expect(line).not.toContain('commands');
  });

  it('shows the category breakdown plus thoughts when expanded', () => {
    const line = turnSummaryLine({
      counts,
      startedAt: 0,
      finishedAt: 5_000,
      expanded: true,
    });
    expect(line).toContain(
      '2 commands, 1 edit, 3 reads, 4 searches, 1 tool, 2 thoughts, 1 failed',
    );
  });

  it('folds to the collapsed total at narrow widths', () => {
    const line = turnSummaryLine(
      { counts, startedAt: 0, finishedAt: 5_000, expanded: false },
      { maxWidth: 40 },
    );
    expect(line.length).toBeLessThanOrEqual(40);
    expect(line).toContain('11 tools, 2 thoughts');
    expect(line).not.toContain('commands');
  });

  it('counts active work without naming its status when collapsed', () => {
    const line = turnSummaryLine({
      counts: {
        ...counts,
        thoughts: 0,
        commands: 0,
        edits: 0,
        reads: 0,
        searches: 0,
        other: 0,
        failed: 0,
        running: 2,
      },
      startedAt: 0,
      expanded: false,
    });
    expect(line).toContain('2 tools');
    expect(line).not.toContain('running');
    expect(line).not.toContain('Thinking');
  });
});
