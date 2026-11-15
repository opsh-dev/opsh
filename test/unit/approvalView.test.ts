import { describe, expect, it } from 'vitest';
import { wrappedLineCount, wrappedTextWindow } from '../../src/ui/input.js';
import {
  answerChoiceLayout,
  answerChoiceMaxRows,
  approvalDialogLayout,
  approvalDialogWidth,
} from '../../src/ui/approvalView.js';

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

describe('answer chooser limits', () => {
  it('reserves space for the answer chooser and custom input', () => {
    expect(answerChoiceMaxRows(30)).toBe(23);
    expect(answerChoiceMaxRows(30, { multiHost: true })).toBe(22);
    expect(answerChoiceMaxRows(10, { editing: true })).toBe(2);
  });
});

describe('approval dialog layout', () => {
  it('caps the dialog width and shrinks it to short details', () => {
    expect(approvalDialogWidth(120)).toBe(88);
    expect(approvalDialogWidth(80)).toBe(76);
    const layout = approvalDialogLayout(120, 30, 'one\ntwo');
    expect(layout.dialogWidth).toBe(88);
    expect(layout.viewport).toEqual({ width: 80, rows: 2 });
    expect(layout.maxScroll).toBe(0);
  });

  it('uses the remaining height and reports the scrollable range', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const layout = approvalDialogLayout(80, 30, text);
    expect(layout.viewport).toEqual({ width: 68, rows: 24 });
    expect(layout.totalLines).toBe(40);
    expect(layout.maxScroll).toBe(16);
  });

  it('reserves rows for the multi-host warning and answer chooser', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    expect(approvalDialogLayout(80, 30, text, { multiHost: true, answerRows: 4 }).viewport.rows).toBe(19);
  });
});

describe('answer choice layout', () => {
  it('includes every option and the custom entry when they fit', () => {
    const layout = answerChoiceLayout(['yes', 'no'], false, 0, 40, 10);
    expect(layout.items.map((item) => item.label)).toEqual([
      'yes',
      'no',
      'Type your own answer',
    ]);
    expect(layout.rows).toBe(3);
    expect(layout.total).toBe(3);
  });

  it('wraps long options and counts their rows', () => {
    const long = 'rotate the logs and keep the retention policy unchanged';
    const layout = answerChoiceLayout(['yes', long], false, 1, 20, 20);

    expect(layout.rows).toBeGreaterThan(1);
    expect(layout.rows).toBeLessThanOrEqual(20);
    expect(layout.items.find((item) => item.index === 1)?.label).toBe(long);
  });

  it('keeps the selected option visible when the list is windowed', () => {
    const options = Array.from({ length: 10 }, (_, index) => `option-${index}`);
    const layout = answerChoiceLayout(options, false, 7, 20, 4);

    expect(layout.items.some((item) => item.index === 7)).toBe(true);
    expect(layout.rows).toBeLessThanOrEqual(4);
  });

  it('reserves one row for the custom-answer input', () => {
    expect(answerChoiceLayout(['yes'], true, 0, 40, 10)).toEqual({
      items: [],
      start: 0,
      rows: 1,
      total: 0,
    });
  });
});
