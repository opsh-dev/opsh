import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/ui/types.js';
import {
  groupTone,
  groupTranscript,
  hostLineCount,
  hostStatusLabel,
  hostStdout,
  type ToolGroup,
} from '../../src/ui/transcriptModel.js';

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
