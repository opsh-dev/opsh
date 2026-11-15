import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/ui/AppController.js';
import { itemHeight, transcriptWindow } from '../../src/ui/transcriptLayout.js';

function tool(id: number): TranscriptItem {
  return { id: `t${id}`, kind: 'tool', text: 'read-only: df -h', at: 0 };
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
    expect(window.maxScrollBack).toBe(90);
    expect(window.atBottom).toBe(true);
    expect(window.start).toBe(89);
    expect(window.offset).toBe(1);
    expect(window.end).toBe(100);
    expect(window.end - window.start).toBeLessThan(items.length);
  });

  it('renders the top window when scrolled all the way up', () => {
    const items = Array.from({ length: 100 }, (_, index) => tool(index));
    const window = transcriptWindow(items, 80, 10, 90, false);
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
    ).toBe(3);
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
    ).toBe(6);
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
    expect(itemHeight(thinking, 80, true)).toBe(1 + 2 + 1);
  });
});
