import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/ui/AppController.js';
import {
  groupTone,
  groupTranscript,
  hostLineCount,
  hostStatusLabel,
  hostStdout,
  itemHeight,
  toolGroupHeight,
  transcriptWindow,
  type ToolGroup,
} from '../../src/ui/transcriptLayout.js';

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

describe('transcript virtualization', () => {
  it('renders a short transcript without scrolling', () => {
    const items = [tool(1), tool(2)];
    const window = transcriptWindow(items, 80, 20, 0, false);
    expect(window.start).toBe(0);
    expect(window.end).toBe(2);
    expect(window.offset).toBe(0);
    expect(window.maxScrollBack).toBe(0);
    expect(window.atBottom).toBe(true);
  });

  it('renders only the bottom window when following output', () => {
    const items = Array.from({ length: 100 }, (_, index) => tool(index));
    const window = transcriptWindow(items, 80, 10, 0, false);
    expect(window.maxScrollBack).toBe(190);
    expect(window.atBottom).toBe(true);
    expect(window.start).toBe(94);
    expect(window.offset).toBe(3);
    expect(window.end).toBe(100);
    expect(window.end - window.start).toBeLessThan(items.length);
  });

  it('renders the top window when scrolled all the way up', () => {
    const items = Array.from({ length: 100 }, (_, index) => tool(index));
    const maxScroll = transcriptWindow(items, 80, 10, 0, false).maxScrollBack;
    const window = transcriptWindow(items, 80, 10, maxScroll, false);
    expect(window.start).toBe(0);
    expect(window.offset).toBe(0);
    expect(window.atBottom).toBe(false);
    expect(window.end).toBeLessThan(20);
  });

  it('clamps scroll-back to the transcript height', () => {
    const items = Array.from({ length: 5 }, (_, index) => tool(index));
    const window = transcriptWindow(items, 80, 10, 999, false);
    expect(window.maxScrollBack).toBe(0);
    expect(window.atBottom).toBe(true);
  });

  it('estimates common item heights in terminal rows', () => {
    expect(itemHeight(tool(1), 80, false)).toBe(1);
    expect(
      itemHeight({ id: 'u', kind: 'user', text: 'check disk', at: 0 }, 80, false),
    ).toBe(2);
    expect(
      itemHeight(
        { id: 'n', kind: 'notice', text: 'one\ntwo', at: 0 },
        80,
        false,
      ),
    ).toBe(2);
    expect(
      itemHeight(
        {
          id: 'h',
          kind: 'host-output',
          host: 'web-01',
          command: 'df -h',
          stdout: 'a\nb\nc',
          stderr: '',
          status: 'ok',
          exitCode: 0,
          durationMs: 1,
          collapsed: false,
          at: 0,
        },
        80,
        false,
      ),
    ).toBe(5);
  });

  it('counts hidden thinking as one streaming row and nothing when idle', () => {
    const thinking: TranscriptItem = {
      id: 'th',
      kind: 'thinking',
      text: 'line one\nline two',
      at: 0,
      streaming: true,
    };
    expect(itemHeight(thinking, 80, false)).toBe(1);
    expect(itemHeight({ ...thinking, streaming: false }, 80, false)).toBe(0);
    expect(itemHeight(thinking, 80, true)).toBe(1 + 2);
  });
});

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

  it('measures a grouped block from its header, summary, and host sections', () => {
    const group = groupTranscript([
      { ...tool(1), tool: 'run_command', risk: 'read-only' },
      host(1, 't1', { stdout: 'a\nb', durationMs: 0 }),
      host(2, 't1', { stdout: '', durationMs: 0 }),
    ])[0] as ToolGroup;
    expect(toolGroupHeight(group, 80)).toBe(9);
    expect(itemHeight(group, 80, false)).toBe(9);
  });

  it('marks blocked results as errors in the block rail', () => {
    const blocked = host(1, 't1', {
      status: 'blocked',
      skippedReason: 'Approval denied',
    }) as Extract<TranscriptItem, { kind: 'host-output' }>;
    expect(groupTone([blocked])).toBe('error');
    expect(hostStatusLabel(blocked)).toBe('blocked');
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
