import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../../../src/ui/transcript/types.js';
import {
  buildTranscriptTurns,
  groupTranscript,
} from '../../../../src/ui/transcript/transcriptModel.js';
import {
  formatTurnDuration,
  retrySummaryLine,
  turnSummaryLine,
} from '../../../../src/ui/transcript/turnSummary.js';
import { groupTone, toolNote, toolParts, toolStepLine } from '../../../../src/ui/transcript/toolGroup.js';
import {
  hostLineCount,
  hostStatusLabel,
  hostStdout,
} from '../../../../src/ui/transcript/hostOutputText.js';
import type { AgentTurnBlock, ToolGroup } from '../../../../src/ui/transcript/blocks.js';

function tool(id: number): TranscriptItem {
  return { id: `t${id}`, kind: 'tool', text: 'read-only: df -h', at: 0 };
}

function host(
  id: number,
  toolId: string | undefined,
  overrides: Partial<Extract<TranscriptItem, { kind: 'host-output' }>> = {},
): TranscriptItem {
  return {
    id: `h${id}`,
    kind: 'host-output',
    host: `web-0${id}`,
    command: 'df -h',
    stdout: 'ok',
    stderr: '',
    status: 'ok',
    exitCode: 0,
    durationMs: 10,
    collapsed: false,
    at: 0,
    ...(toolId ? { toolId } : {}),
    ...overrides,
  };
}

describe('tool call grouping', () => {
  it('folds host results into the preceding tool block', () => {
    const toolItem = { ...tool(1), tool: 'run_command', risk: 'read-only', hosts: ['web-01', 'web-02'] };
    const items = [toolItem, host(1, 't1'), host(2, 't1'), tool(2)];
    const blocks = groupTranscript(items);
    expect(blocks.map((block) => block.kind)).toEqual(['tool-group', 'tool']);
    expect((blocks[0] as ToolGroup).outputs.map((item) => item.host)).toEqual(['web-01', 'web-02']);
  });

  it('starts a block as soon as the tool declares its hosts', () => {
    const blocks = groupTranscript([
      { ...tool(1), tool: 'run_command', hosts: ['web-01'] },
    ]);
    expect(blocks[0]?.kind).toBe('tool-group');
    expect((blocks[0] as ToolGroup).outputs).toEqual([]);
  });

  it('groups id-less host results but stops at a different tool', () => {
    const legacy = groupTranscript([tool(1), host(1, undefined)]);
    expect(legacy[0]?.kind).toBe('tool-group');

    const foreign = groupTranscript([tool(1), host(1, 'other')]);
    expect(foreign.map((block) => block.kind)).toEqual(['tool', 'host-output']);
  });

  it('groups interleaved parallel results by tool id', () => {
    const first = { ...tool(1), tool: 'list_files', text: 'read-only: src', hosts: ['local'] };
    const second = { ...tool(2), tool: 'glob', text: 'read-only: src/**/*.ts', hosts: ['local'] };
    const blocks = groupTranscript([
      first,
      second,
      host(1, 't1', { host: 'local' }),
      host(2, 't2', { host: 'local' }),
    ]);
    expect(blocks.map((block) => block.kind)).toEqual(['tool-group', 'tool-group']);
    expect((blocks[0] as ToolGroup).outputs.map((item) => item.id)).toEqual(['h1']);
    expect((blocks[1] as ToolGroup).outputs.map((item) => item.id)).toEqual(['h2']);
    expect(toolStepLine(blocks[0] as ToolGroup)).toBe('✓ list · src · local');
    expect(toolStepLine(blocks[1] as ToolGroup)).toBe('✓ glob · src/**/*.ts · local');
  });

  it('prefers structured detail and risk over parsing the legacy text', () => {
    const item = {
      ...tool(1),
      text: 'unstructured legacy text',
      risk: 'modifying',
      detail: 'src/app.ts',
      tool: 'write_file',
    } as ToolGroup['tool'];
    expect(toolParts(item)).toMatchObject({
      name: 'write_file',
      label: 'write',
      risk: 'modifying',
      summary: 'src/app.ts',
    });
  });

  it('renders local tool headers consistently', () => {
    const toolItem = { ...tool(1), tool: 'list_files', text: 'read-only: src', hosts: ['local'] };
    const group: ToolGroup = {
      kind: 'tool-group',
      id: 'group-t1',
      tool: toolItem as ToolGroup['tool'],
      outputs: [host(1, 't1', { host: 'local' }) as ToolGroup['outputs'][number]],
    };
    expect(toolStepLine(group)).toBe('✓ list · src · local');
  });

  it('marks blocked results as errors in the block rail', () => {
    const blocked = host(1, 't1', {
      status: 'blocked',
      skippedReason: 'Approval denied',
    }) as Extract<TranscriptItem, { kind: 'host-output' }>;
    expect(groupTone([blocked])).toBe('error');
    expect(hostStatusLabel(blocked)).toBe('blocked');
  });

  it('surfaces the first reason for a collapsed tool row', () => {
    const toolItem = { ...tool(1), tool: 'run_command', text: 'modifying: uptime', hosts: ['local'] };
    const blocked = host(1, 't1', {
      host: 'local',
      status: 'blocked',
      skippedReason: 'Plan mode blocks local commands',
    }) as Extract<TranscriptItem, { kind: 'host-output' }>;
    expect(
      toolNote({
        kind: 'tool-group',
        id: 'group-t1',
        tool: toolItem as ToolGroup['tool'],
        outputs: [blocked],
      }),
    ).toBe('reason: Plan mode blocks local commands');
    const failed = host(2, 't2', {
      status: 'failed',
      error: 'permission denied',
    }) as Extract<TranscriptItem, { kind: 'host-output' }>;
    expect(
      toolNote({
        kind: 'tool-group',
        id: 'group-t2',
        tool: toolItem as ToolGroup['tool'],
        outputs: [failed],
      }),
    ).toBe('permission denied');
  });

  it('trims trailing blank lines from displayed output', () => {
    const item = host(1, 't1', { stdout: 'a\nb\n' }) as Extract<
      TranscriptItem,
      { kind: 'host-output' }
    >;
    expect(hostStdout(item)).toBe('a\nb');
    expect(hostLineCount(item)).toBe(2);
  });
});

describe('agent turn layout', () => {
  it('keeps the prompt, narrative, execution steps, and one final answer', () => {
    const items: TranscriptItem[] = [
      { id: 'u1', kind: 'user', text: 'Check disk usage', at: 0, turnId: 'turn-1' },
      { id: 'a1', kind: 'assistant', text: 'I will check the disks.', at: 10, turnId: 'turn-1' },
      {
        id: 'th1',
        kind: 'thinking',
        text: 'Reason about targets.',
        at: 20,
        turnId: 'turn-1',
        durationMs: 2_100,
      },
      {
        id: 'tool1',
        kind: 'tool',
        text: 'read-only: df -h',
        at: 30,
        tool: 'run_command',
        hosts: ['web-01', 'web-02'],
        turnId: 'turn-1',
      },
      {
        ...host(1, 'tool1', { at: 40 }),
        turnId: 'turn-1',
      },
      { id: 'a2', kind: 'assistant', text: 'Disk usage is healthy.', at: 100, turnId: 'turn-1' },
      {
        id: 's1',
        kind: 'summary',
        text: 'Disk usage is healthy.',
        at: 110,
        status: 'completed',
        turnId: 'turn-1',
      },
    ];
    const blocks = buildTranscriptTurns(items, {
      'turn-1': {
        id: 'turn-1',
        expanded: false,
        startedAt: 0,
        finishedAt: 18_400,
      },
    });

    expect(blocks).toHaveLength(1);
    const turn = blocks[0] as AgentTurnBlock;
    expect(turn.kind).toBe('agent-turn');
    expect(turn.user?.text).toBe('Check disk usage');
    expect(turn.intermediate.map((item) => item.text)).toEqual(['I will check the disks.']);
    expect(turn.steps.map((step) => (step.kind === 'assistant' ? 'narrative' : step.kind))).toEqual([
      'narrative',
      'thinking',
      'tool-group',
    ]);
    // The duplicate streamed answer wins over the task summary.
    expect(turn.final?.kind).toBe('assistant');
    expect(turn.final?.text).toBe('Disk usage is healthy.');
    expect(turn.counts).toEqual({
      thoughts: 1,
      commands: 1,
      edits: 0,
      reads: 0,
      searches: 0,
      other: 0,
      failed: 0,
      running: 0,
    });
    expect(turnSummaryLine(turn)).toContain('1 command, 1 thought');
    expect(turnSummaryLine(turn)).toContain('18.4s');
    expect(turnSummaryLine(turn)).toContain('ctrl+o to expand');
    expect(turnSummaryLine(turn, { showHint: false })).not.toContain('ctrl+o');
    expect(turnSummaryLine(turn, { showHint: false })).toContain('1 command, 1 thought');
  });

  it('counts all tool categories as commands and keeps thoughts separate', () => {
    const line = turnSummaryLine({
      counts: {
        thoughts: 2,
        commands: 2,
        edits: 1,
        reads: 3,
        searches: 4,
        other: 1,
        failed: 0,
        running: 0,
      },
      startedAt: 0,
      finishedAt: 5_000,
      expanded: true,
    });
    expect(line).toContain('11 commands, 2 thoughts');
  });

  it('keeps queued prompts out of the running turn grouping', () => {
    const items: TranscriptItem[] = [
      { id: 'u1', kind: 'user', text: 'first', at: 0, turnId: 'turn-1' },
      { id: 'a1', kind: 'assistant', text: 'working', at: 10, turnId: 'turn-1' },
      {
        id: 'q1',
        kind: 'user',
        text: 'second',
        at: 20,
        mode: 'plan',
        queued: true,
      },
      {
        id: 'tool1',
        kind: 'tool',
        text: 'read-only: uptime',
        at: 30,
        tool: 'run_command',
        hosts: ['web-01'],
        turnId: 'turn-1',
      },
      { ...host(1, 'tool1', { at: 40 }), turnId: 'turn-1' },
    ];
    const blocks = buildTranscriptTurns(items, {
      'turn-1': {
        id: 'turn-1',
        expanded: false,
        startedAt: 0,
      },
    });

    expect(blocks.map((block) => block.kind)).toEqual(['agent-turn', 'agent-turn']);
    const running = blocks[0] as AgentTurnBlock;
    expect(running.id).toBe('turn-1');
    expect(running.steps.map((step) => step.kind)).toContain('tool-group');
    const waiting = blocks[1] as AgentTurnBlock;
    expect(waiting.user).toMatchObject({ text: 'second', queued: true, mode: 'plan' });
    expect(waiting.steps).toHaveLength(0);
  });

  it('reads expansion and live timestamps from turn state', () => {
    const items: TranscriptItem[] = [
      { id: 'u2', kind: 'user', text: 'Check', at: 0, turnId: 'turn-2' },
      { id: 'a2', kind: 'assistant', text: 'Working', at: 10, turnId: 'turn-2' },
    ];
    const blocks = buildTranscriptTurns(items, {
      'turn-2': {
        id: 'turn-2',
        expanded: true,
        startedAt: 1_000,
      },
    });
    const turn = blocks[0] as AgentTurnBlock;
    expect(turn.expanded).toBe(true);
    expect(turn.startedAt).toBe(1_000);
    expect(turn.finishedAt).toBeUndefined();
    expect(formatTurnDuration(18_400)).toBe('18.4s');
    expect(turnSummaryLine(turn, { now: 5_000 })).toContain('4.0s');
    expect(turnSummaryLine(turn, { now: 5_000 })).toContain('ctrl+o to collapse');
  });

  it('keeps a partial streamed answer and adds a cancel notice after it', () => {
    const items: TranscriptItem[] = [
      { id: 'u1', kind: 'user', text: 'Check disk usage', at: 0, turnId: 'turn-cancel' },
      { id: 'a1', kind: 'assistant', text: 'Disk usage is currently', at: 10, turnId: 'turn-cancel' },
      {
        id: 's1',
        kind: 'summary',
        text: 'Task cancelled by the operator.',
        at: 20,
        status: 'cancelled',
        turnId: 'turn-cancel',
      },
    ];
    const blocks = buildTranscriptTurns(items, {
      'turn-cancel': {
        id: 'turn-cancel',
        expanded: false,
        startedAt: 0,
        finishedAt: 20,
      },
    });
    const turn = blocks[0] as AgentTurnBlock;
    expect(turn.final).toMatchObject({ kind: 'assistant', text: 'Disk usage is currently' });
    expect(turn.steps).toEqual([]);
    expect(turn.afterFinal).toMatchObject([
      { kind: 'notice', text: 'Task cancelled by the operator.', tone: 'info' },
    ]);
  });

  it('shows a live retry countdown on the active turn', () => {
    const items: TranscriptItem[] = [
      { id: 'u3', kind: 'user', text: 'Check', at: 0, turnId: 'turn-3' },
    ];
    const blocks = buildTranscriptTurns(items, {
      'turn-3': {
        id: 'turn-3',
        expanded: false,
        startedAt: 1_000,
        retry: {
          attempt: 2,
          maxAttempts: 3,
          retryAt: 12_000,
          message: 'gemini rate limited (HTTP 429)',
        },
      },
    });
    const turn = blocks[0] as AgentTurnBlock;
    expect(turn.retry?.attempt).toBe(2);
    expect(retrySummaryLine(turn.retry!, 5_000)).toBe(
      'retrying in 7s (2/3) · gemini rate limited (HTTP 429)',
    );
    // Retry text is a standalone line, not part of the collapsible trace.
    expect(turnSummaryLine(turn, { now: 5_000 })).not.toContain('retrying');
  });
});

describe('direct command turns', () => {
  it('keeps /run output visible as a standalone grouped block', () => {
    const blocks = buildTranscriptTurns([
      {
        id: 'tool-1',
        kind: 'tool',
        text: 'read-only: uptime',
        at: 0,
        tool: 'run_command',
        hosts: ['web-01'],
        byUser: true,
        userCommand: 'uptime',
        turnId: 'direct-1',
      },
      { ...host(1, 'tool-1'), turnId: 'direct-1' },
      {
        id: 'summary-1',
        kind: 'summary',
        text: 'Command completed on all hosts.',
        at: 20,
        status: 'completed',
        turnId: 'direct-1',
      },
    ]);
    expect(blocks).toHaveLength(1);
    const turn = blocks[0]! as Extract<(typeof blocks)[number], { kind: 'command-turn' }>;
    expect(turn.kind).toBe('command-turn');
    expect(turn.prompt).toBe('uptime');
    expect(turn.sections.map((section) => section.kind)).toEqual(['tool-group', 'text']);
  });
});

describe('command turns', () => {
  it('keeps structured command sections under the You prompt', () => {
    const blocks = buildTranscriptTurns([
      {
        id: 'cmd-1',
        kind: 'command',
        command: '/status',
        text: 'policy: build',
        at: 0,
        tone: 'success',
        footer: 'Saved per model',
        sections: [
          { kind: 'report', title: 'Status', text: 'policy: build', tone: 'success' },
          { kind: 'notice', text: 'Context is empty' },
        ],
      },
    ]);
    expect(blocks).toHaveLength(1);
    const turn = blocks[0]! as Extract<(typeof blocks)[number], { kind: 'command-turn' }>;
    expect(turn.kind).toBe('command-turn');
    expect(turn.prompt).toBe('/status');
    expect(turn.footer).toBe('Saved per model');
    expect(turn.sections.map((section) => section.kind)).toEqual(['report', 'notice']);
  });
});
