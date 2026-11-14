import { describe, expect, it } from 'vitest';
import { wrappedLineCount, wrappedTextWindow } from '../../src/ui/input.js';
import { approvalViewport, answerChoiceRows } from '../../src/ui/approvalView.js';

describe('wrapped text windows', () => {
  it('hard-wraps long lines', () => {
    expect(wrappedLineCount('abcdefghij', 4)).toBe(3);
    expect(wrappedTextWindow('abcdefghij', 4, 10).lines.map((line) => line.before + line.after)).toEqual([
      'abcd',
      'efgh',
      'ij',
    ]);
  });

  it('keeps the cursor visible in a wrapped line', () => {
    const view = wrappedTextWindow('abcdefghij', 4, 2, { cursor: 6 });
    expect(view.cursorLine).toBe(1);
    expect(view.lines[1]).toEqual({ before: 'ef', after: 'gh', cursor: true });
  });

  it('places the cursor at the end of a wrapped line', () => {
    const view = wrappedTextWindow('abcdefghij', 4, 3, { cursor: 10 });
    expect(view.lines[2]).toEqual({ before: 'ij', after: '', cursor: true });
  });

  it('handles empty text and lines', () => {
    expect(wrappedTextWindow('', 10, 4, { cursor: 0 }).lines).toEqual([
      { before: '', after: '', cursor: true },
    ]);
    expect(wrappedTextWindow('a\n\nb', 10, 4, { cursor: 3 }).lines.map((line) => line.before + line.after)).toEqual([
      'a',
      '',
      'b',
    ]);
  });

  it('scrolls to a top line and clamps it', () => {
    const text = Array.from({ length: 10 }, (_, index) => `line${index}`).join('\n');
    const view = wrappedTextWindow(text, 40, 3, { top: 2 });
    expect(view.startLine).toBe(2);
    expect(view.endLine).toBe(5);
    expect(view.lines.map((line) => line.before)).toEqual(['line2', 'line3', 'line4']);

    const clamped = wrappedTextWindow(text, 40, 3, { top: 100 });
    expect(clamped.startLine).toBe(7);
    expect(clamped.endLine).toBe(10);
  });
});

describe('approval viewport', () => {
  it('accounts for the edit hint, multi-host warning, and answer rows', () => {
    expect(approvalViewport(80, 30, { editing: false })).toEqual({ width: 72, rows: 24 });
    expect(approvalViewport(80, 30, { editing: true })).toEqual({ width: 72, rows: 23 });
    expect(approvalViewport(80, 30, { multiHost: true })).toEqual({ width: 72, rows: 23 });
    expect(approvalViewport(80, 30, { answerRows: 1 })).toEqual({ width: 72, rows: 23 });
    expect(approvalViewport(80, 30, { answerRows: 4 })).toEqual({ width: 72, rows: 20 });
  });

  it('caps the answer chooser at eight rows', () => {
    expect(answerChoiceRows(0, true)).toBe(1);
    expect(answerChoiceRows(2, false)).toBe(3);
    expect(answerChoiceRows(10, false)).toBe(8);
    expect(answerChoiceRows(10, true)).toBe(1);
  });
});
