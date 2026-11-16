import { describe, expect, it } from 'vitest';
import {
  backspaceAtCursor,
  clampCursor,
  cursorLineColumn,
  deleteAtCursor,
  insertTextAtCursor,
  moveCursor,
  moveCursorLine,
  moveCursorVisualLine,
  promptTextWidth,
  splitAtCursor,
  splitCaret,
  visibleInput,
  inputOffsetAt,
  inputOffsetFromMouse,
  inputSegments,
  visibleMultilineInput,
} from '../../src/ui/input.js';

describe('text input editing', () => {
  it('inserts at the cursor instead of only appending', () => {
    expect(insertTextAtCursor('hello', 2, 'XX')).toEqual({ text: 'heXXllo', cursor: 4 });
    expect(insertTextAtCursor('hello', 0, '>')).toEqual({ text: '>hello', cursor: 1 });
    expect(insertTextAtCursor('hello', 5, '!')).toEqual({ text: 'hello!', cursor: 6 });
  });

  it('edits by Unicode code point', () => {
    expect(insertTextAtCursor('a😀b', 2, 'X')).toEqual({ text: 'a😀Xb', cursor: 3 });
    expect(backspaceAtCursor('a😀b', 2)).toEqual({ text: 'ab', cursor: 1 });
    expect(deleteAtCursor('a😀b', 1)).toEqual({ text: 'ab', cursor: 1 });
  });

  it('inserts newlines and splits text around the cursor', () => {
    expect(insertTextAtCursor('hello', 5, '\nworld')).toEqual({ text: 'hello\nworld', cursor: 11 });
    expect(splitAtCursor('ab\ncd', 3)).toEqual({ before: 'ab\n', after: 'cd' });
  });

  it('backspaces before the cursor and deletes at the cursor', () => {
    expect(backspaceAtCursor('hello', 3)).toEqual({ text: 'helo', cursor: 2 });
    expect(backspaceAtCursor('hello', 0)).toEqual({ text: 'hello', cursor: 0 });
    expect(deleteAtCursor('hello', 2)).toEqual({ text: 'helo', cursor: 2 });
    expect(deleteAtCursor('hello', 5)).toEqual({ text: 'hello', cursor: 5 });
  });

  it('clamps cursor movement to the text', () => {
    expect(clampCursor('hello', 99)).toBe(5);
    expect(clampCursor('hello', -2)).toBe(0);
    expect(moveCursor('hello', 2, 1)).toBe(3);
    expect(moveCursor('hello', 2, -9)).toBe(0);
  });

  it('finds the cursor line and moves vertically', () => {
    expect(cursorLineColumn('ab\ncd', 4)).toEqual({ lines: ['ab', 'cd'], line: 1, column: 1 });
    expect(moveCursorLine('ab\ncd', 1, 1)).toBe(4);
    expect(moveCursorLine('ab\ncd', 4, -1)).toBe(1);
    expect(moveCursorLine('abcdef\nx', 6, 1)).toBe(8);
  });
});

describe('multiline prompt window', () => {
  it('keeps the cursor line visible in a max-height window', () => {
    const view = visibleMultilineInput('1\n2\n3\n4\n5', 8, 10, 3);
    expect(view.startLine).toBe(2);
    expect(view.endLine).toBe(5);
    expect(view.totalLines).toBe(5);
    expect(view.cursorLine).toBe(4);
    expect(view.lines.map((line) => line.cursor)).toEqual([false, false, true]);
    expect(view.lines[2]?.after).toBe('5');
  });

  it('starts at the top when the cursor is near the top', () => {
    const view = visibleMultilineInput('1\n2\n3\n4\n5', 0, 10, 3);
    expect(view.startLine).toBe(0);
    expect(view.endLine).toBe(3);
  });

  it('renders a single-line input as one row', () => {
    const view = visibleMultilineInput('hello', 2, 20, 8);
    expect(view.totalLines).toBe(1);
    expect(view.lines).toEqual([{ before: 'he', after: 'llo', cursor: true }]);
  });

  it('hard-wraps a long logical line into visual rows', () => {
    const view = visibleMultilineInput('abcdefghij', 6, 4, 4);
    expect(view.totalLines).toBe(3);
    expect(view.lines).toEqual([
      { before: 'abcd', after: '', cursor: false },
      { before: 'ef', after: 'gh', cursor: true },
      { before: 'ij', after: '', cursor: false },
    ]);
  });

  it('prefers word boundaries when wrapping', () => {
    const view = visibleMultilineInput('hello world again', 0, 8, 4);
    expect(view.totalLines).toBe(3);
    expect(view.lines.map((line) => line.before + line.after)).toEqual([
      'hello ',
      'world ',
      'again',
    ]);
  });

  it('shows a cursor at a wrap boundary on the next visual row', () => {
    const view = visibleMultilineInput('abcdefgh', 4, 4, 4);
    expect(view.cursorLine).toBe(1);
    expect(view.lines[1]).toEqual({ before: '', after: 'efgh', cursor: true });
  });

  it('wraps each logical line independently', () => {
    const view = visibleMultilineInput('abcd\nefgh', 0, 2, 4);
    expect(view.totalLines).toBe(4);
    expect(view.lines.map((line) => line.before + line.after)).toEqual([
      'ab',
      'cd',
      'ef',
      'gh',
    ]);
  });

  it('keeps the wrapped cursor row visible in a window', () => {
    const view = visibleMultilineInput('a'.repeat(20), 16, 5, 2);
    expect(view.totalLines).toBe(4);
    expect(view.startLine).toBe(2);
    expect(view.endLine).toBe(4);
    expect(view.cursorLine).toBe(3);
    expect(view.lines[1]).toEqual({ before: 'a', after: 'aaaa', cursor: true });
  });

  it('moves the cursor between visual rows', () => {
    expect(moveCursorVisualLine('abcdefghij', 6, -1, 4)).toBe(2);
    expect(moveCursorVisualLine('abcdefghij', 6, 1, 4)).toBe(10);
    expect(moveCursorVisualLine('abcd\nefgh', 2, 1, 10)).toBe(7);
    expect(moveCursorVisualLine('abcd\nefgh', 4, 1, 10)).toBe(9);
    expect(moveCursorVisualLine('abcd', 2, -1, 4)).toBe(2);
  });

  it('derives the prompt text width from the box width', () => {
    expect(promptTextWidth(80)).toBe(74);
    expect(promptTextWidth(12)).toBe(10);
  });

  it('places the block caret on the character after the insertion point', () => {
    expect(splitCaret('abc')).toEqual({ caret: 'a', rest: 'bc' });
    expect(splitCaret('')).toEqual({ caret: ' ', rest: '' });
    expect(splitCaret('😀x')).toEqual({ caret: '😀', rest: 'x' });
  });
});

describe('visible prompt window', () => {
  it('shows the whole input when it fits', () => {
    expect(visibleInput('hello', 2, 20)).toEqual({ before: 'he', after: 'llo' });
  });

  it('keeps the cursor visible with ellipses on both sides', () => {
    expect(visibleInput('abcdef', 3, 4)).toEqual({ before: '…c', after: 'd…' });
  });

  it('does not hide the beginning when the cursor is at the start', () => {
    expect(visibleInput('abcdef', 0, 4)).toEqual({ before: '', after: 'ab…' });
  });

  it('does not hide the end when the cursor is at the end', () => {
    expect(visibleInput('abcdef', 6, 4)).toEqual({ before: '…ef', after: '' });
  });
});

describe('prompt segment offsets', () => {
  it('maps visual rows and columns back to code-point offsets', () => {
    expect(inputSegments('hello world', 8).map((segment) => segment.text)).toEqual([
      'hello ',
      'world',
    ]);
    expect(inputOffsetAt('hello world', 8, 0, 3)).toBe(3);
    expect(inputOffsetAt('hello world', 8, 1, 2)).toBe(8);
  });

  it('accounts for hard newlines between visual rows', () => {
    expect(inputOffsetAt('a\nb', 10, 1, 0)).toBe(2);
  });

  it('maps a mouse click in the prompt to a cursor offset', () => {
    const view = { left: 10, top: 5, width: 20, lines: 2, startLine: 0 };
    expect(inputOffsetFromMouse('hello world', 13, 5, view)).toBe(0);
    expect(inputOffsetFromMouse('hello world', 18, 5, view)).toBe(5);
    expect(inputOffsetFromMouse('a\nb', 13, 6, { ...view, startLine: 1 })).toBe(2);
    expect(inputOffsetFromMouse('hello', 13, 4, view)).toBeUndefined();
    expect(inputOffsetFromMouse('hello', 13, 7, view)).toBeUndefined();
    expect(inputOffsetFromMouse('hello', 9, 5, view)).toBeUndefined();
  });
});
