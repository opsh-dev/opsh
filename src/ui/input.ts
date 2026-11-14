export interface TextInputState {
  text: string;
  cursor: number;
}

export interface VisibleInput {
  /** Text before the cursor. */
  before: string;
  /** Text at and after the cursor. */
  after: string;
}

export function textLength(text: string): number {
  return Array.from(text).length;
}

export function clampCursor(text: string, cursor: number): number {
  const value = Number.isFinite(cursor) ? Math.trunc(cursor) : 0;
  return Math.max(0, Math.min(textLength(text), value));
}

export function splitAtCursor(text: string, cursor: number): VisibleInput {
  const chars = Array.from(text);
  const at = clampCursor(text, cursor);
  return {
    before: chars.slice(0, at).join(''),
    after: chars.slice(at).join(''),
  };
}

export function insertTextAtCursor(text: string, cursor: number, insertion: string): TextInputState {
  const chars = Array.from(text);
  const at = clampCursor(text, cursor);
  const inserted = Array.from(insertion);
  chars.splice(at, 0, ...inserted);
  return { text: chars.join(''), cursor: at + inserted.length };
}

export function backspaceAtCursor(text: string, cursor: number): TextInputState {
  const chars = Array.from(text);
  const at = clampCursor(text, cursor);
  if (at === 0) return { text, cursor: at };
  chars.splice(at - 1, 1);
  return { text: chars.join(''), cursor: at - 1 };
}

export function deleteAtCursor(text: string, cursor: number): TextInputState {
  const chars = Array.from(text);
  const at = clampCursor(text, cursor);
  if (at >= chars.length) return { text, cursor: at };
  chars.splice(at, 1);
  return { text: chars.join(''), cursor: at };
}

export function moveCursor(text: string, cursor: number, delta: number): number {
  return clampCursor(text, cursor + delta);
}

export interface CursorLineColumn {
  lines: string[];
  line: number;
  column: number;
}

export function cursorLineColumn(text: string, cursor: number): CursorLineColumn {
  const chars = Array.from(text);
  const at = clampCursor(text, cursor);
  const lines = text.split('\n');
  let line = 0;
  let column = 0;
  for (let i = 0; i < at; i++) {
    if (chars[i] === '\n') {
      line++;
      column = 0;
    } else {
      column++;
    }
  }
  return { lines, line, column };
}

export function moveCursorLine(text: string, cursor: number, delta: number): number {
  const { lines, line, column } = cursorLineColumn(text, cursor);
  const targetLine = Math.max(0, Math.min(lines.length - 1, line + delta));
  if (targetLine === line) return clampCursor(text, cursor);

  let offset = 0;
  for (let i = 0; i < targetLine; i++) offset += Array.from(lines[i] ?? '').length + 1;
  return offset + Math.min(column, Array.from(lines[targetLine] ?? '').length);
}

export interface VisibleInputLine {
  before: string;
  after: string;
  cursor: boolean;
}

export interface VisibleMultilineInput {
  lines: VisibleInputLine[];
  startLine: number;
  endLine: number;
  totalLines: number;
  cursorLine: number;
}

/** Build a max-height window of input lines, keeping the cursor line visible. */
export function visibleMultilineInput(
  text: string,
  cursor: number,
  width: number,
  maxLines: number,
): VisibleMultilineInput {
  const { lines, line: cursorLine, column } = cursorLineColumn(text, cursor);
  const totalLines = lines.length;
  const size = Math.max(1, Math.min(Math.max(1, Math.trunc(maxLines)), totalLines));
  const startLine = Math.max(0, Math.min(cursorLine - Math.floor(size / 2), totalLines - size));
  const endLine = startLine + size;
  const visible: VisibleInputLine[] = [];

  for (let i = startLine; i < endLine; i++) {
    const lineText = lines[i] ?? '';
    const isCursorLine = i === cursorLine;
    const shown = visibleInput(lineText, isCursorLine ? column : 0, width);
    visible.push({ ...shown, cursor: isCursorLine });
  }

  return {
    lines: visible,
    startLine,
    endLine,
    totalLines,
    cursorLine,
  };
}

/**
 * Return the portion of a single-line input that fits in `width` cells.
 * The window follows the cursor and uses an ellipsis on either truncated side.
 */
export function visibleInput(text: string, cursor: number, width: number): VisibleInput {
  const chars = Array.from(text);
  const at = clampCursor(text, cursor);
  const budget = Math.max(1, Math.trunc(width));

  if (chars.length <= budget) {
    return {
      before: chars.slice(0, at).join(''),
      after: chars.slice(at).join(''),
    };
  }

  // Reserve one cell on each side for a possible ellipsis.
  const innerBudget = Math.max(1, budget - 2);
  let start = Math.max(0, at - Math.floor(innerBudget / 2));
  let end = Math.min(chars.length, start + innerBudget);
  if (end - start < innerBudget) start = Math.max(0, end - innerBudget);

  const prefix = start > 0 ? '…' : '';
  const suffix = end < chars.length ? '…' : '';
  return {
    before: `${prefix}${chars.slice(start, at).join('')}`,
    after: `${chars.slice(at, end).join('')}${suffix}`,
  };
}
