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

export interface WrappedTextWindow {
  lines: VisibleInputLine[];
  startLine: number;
  endLine: number;
  totalLines: number;
  cursorLine?: number;
}

interface VisualLine {
  text: string;
  cursor?: number;
}

function visualLines(text: string, width: number, cursor?: number): { lines: VisualLine[]; cursorLine?: number } {
  const budget = Math.max(1, Math.trunc(width));
  const logical = text.split('\n');
  const cursorPosition = cursor === undefined ? undefined : cursorLineColumn(text, cursor);
  const lines: VisualLine[] = [];
  let cursorLine: number | undefined;

  for (let lineIndex = 0; lineIndex < logical.length; lineIndex++) {
    const chars = Array.from(logical[lineIndex] ?? '');
    if (chars.length === 0) {
      const onCursor = cursorPosition?.line === lineIndex && cursorPosition.column === 0;
      if (onCursor) cursorLine = lines.length;
      lines.push({ text: '', ...(onCursor ? { cursor: 0 } : {}) });
      continue;
    }

    const chunks = Math.ceil(chars.length / budget);
    const isCursorLine = cursorPosition?.line === lineIndex;
    const cursorChunk = isCursorLine
      ? cursorPosition!.column === chars.length && chars.length % budget === 0
        ? chunks - 1
        : Math.floor(cursorPosition!.column / budget)
      : undefined;

    for (let chunk = 0; chunk < chunks; chunk++) {
      const start = chunk * budget;
      const end = Math.min(chars.length, start + budget);
      const line: VisualLine = { text: chars.slice(start, end).join('') };
      if (cursorChunk === chunk) {
        cursorLine = lines.length;
        line.cursor = cursorPosition!.column - start;
      }
      lines.push(line);
    }
  }

  return { lines, cursorLine };
}

/** Number of visual lines after hard-wrapping at `width`. */
export function wrappedLineCount(text: string, width: number): number {
  return visualLines(text, width).lines.length;
}

/** Build a wrapped, height-limited window of text around the cursor or a top offset. */
export function wrappedTextWindow(
  text: string,
  width: number,
  maxLines: number,
  options: { cursor?: number; top?: number } = {},
): WrappedTextWindow {
  const { lines, cursorLine } = visualLines(text, width, options.cursor);
  const totalLines = lines.length;
  const size = Math.max(1, Math.min(Math.max(1, Math.trunc(maxLines)), totalLines));
  const start =
    cursorLine !== undefined
      ? Math.max(0, Math.min(cursorLine - Math.floor(size / 2), totalLines - size))
      : Math.max(0, Math.min(Math.max(0, Math.trunc(options.top ?? 0)), totalLines - size));
  const end = start + size;

  return {
    lines: lines.slice(start, end).map((line) => {
      if (line.cursor === undefined) return { before: line.text, after: '', cursor: false };
      const split = splitAtCursor(line.text, line.cursor);
      return { before: split.before, after: split.after, cursor: true };
    }),
    startLine: start,
    endLine: end,
    totalLines,
    ...(cursorLine === undefined ? {} : { cursorLine }),
  };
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
