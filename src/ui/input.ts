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

/**
 * Split the text following the cursor into the character under a block caret
 * and the remainder. An end-of-line cursor gets a space to sit on.
 */
export function splitCaret(after: string): { caret: string; rest: string } {
  const chars = Array.from(after);
  if (chars.length === 0) return { caret: ' ', rest: '' };
  return { caret: chars[0]!, rest: chars.slice(1).join('') };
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

/** Text width inside the prompt after horizontal padding and the prefix. */
export function promptTextWidth(boxWidth: number): number {
  return Math.max(10, boxWidth - 6);
}

export interface InputSegment {
  text: string;
  /** Code-point offset of the segment start in the full input. */
  start: number;
  /** Exclusive code-point offset of the segment end. */
  end: number;
}

type PromptSegment = InputSegment;

/** Split the prompt into hard-wrapped visual lines, preserving newlines. */
function promptSegments(text: string, width: number): PromptSegment[] {
  const budget = Math.max(1, Math.trunc(width));
  const segments: PromptSegment[] = [];
  let offset = 0;

  for (const logicalLine of text.split('\n')) {
    const chars = Array.from(logicalLine);
    if (chars.length === 0) {
      segments.push({ text: '', start: offset, end: offset });
      offset += 1;
      continue;
    }

    let start = 0;
    while (start < chars.length) {
      let end = start;
      let lastSpace = -1;
      while (end < chars.length && end - start < budget) {
        if (/\s/.test(chars[end]!)) lastSpace = end;
        end++;
      }
      // Prefer a word boundary, but hard-break a word longer than the line.
      if (end < chars.length && lastSpace > start) end = lastSpace + 1;
      segments.push({
        text: chars.slice(start, end).join(''),
        start: offset + start,
        end: offset + end,
      });
      start = end;
    }
    offset += chars.length + 1;
  }

  return segments;
}

/** Visual prompt segments with their absolute code-point offsets. */
export function inputSegments(text: string, width: number): InputSegment[] {
  return promptSegments(text, width);
}

/** Map a visual prompt row and column to a code-point offset in the input. */
export function inputOffsetAt(
  text: string,
  width: number,
  visualLine: number,
  column: number,
): number {
  const segments = promptSegments(text, width);
  if (segments.length === 0) return 0;
  const index = Math.max(0, Math.min(segments.length - 1, Math.trunc(visualLine)));
  const segment = segments[index]!;
  const widthInChars = Array.from(segment.text).length;
  const offset = Math.max(0, Math.min(widthInChars, Math.trunc(column)));
  return segment.start + offset;
}

/** The prompt text viewport, in OpenTUI's global zero-based cell coordinates. */
export interface PromptMouseView {
  left: number;
  top: number;
  width: number;
  lines: number;
  startLine: number;
}

/**
 * Map a mouse click in the prompt to a code-point cursor offset. Native
 * OpenTUI selection owns highlighting and copying; this only places the
 * blinking text cursor when the prompt is clicked.
 */
export function inputOffsetFromMouse(
  text: string,
  x: number,
  y: number,
  view: PromptMouseView,
): number | undefined {
  const line = y - view.top;
  if (line < 0 || line >= view.lines) return undefined;
  if (x < view.left || x >= view.left + view.width + 3) return undefined;
  const column = Math.max(0, Math.min(view.width, x - view.left - 3));
  return inputOffsetAt(text, view.width, view.startLine + line, column);
}

/**
 * Find the visual line containing a cursor offset. A wrap boundary belongs to
 * the next visual line, while a logical newline belongs to the previous line.
 */
function segmentAt(segments: PromptSegment[], cursor: number): number {
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    if (cursor < segment.start) continue;
    if (cursor < segment.end) return index;
    if (cursor === segment.end) {
      const next = segments[index + 1];
      if (next?.start === cursor) return index + 1;
      return index;
    }
  }
  return segments.length - 1;
}

/** Build a max-height window of wrapped visual input lines, keeping the cursor visible. */
export function visibleMultilineInput(
  text: string,
  cursor: number,
  width: number,
  maxLines: number,
): VisibleMultilineInput {
  const segments = promptSegments(text, width);
  const at = clampCursor(text, cursor);
  const cursorLine = segmentAt(segments, at);
  const totalLines = segments.length;
  const size = Math.max(1, Math.min(Math.max(1, Math.trunc(maxLines)), totalLines));
  const startLine = Math.max(0, Math.min(cursorLine - Math.floor(size / 2), totalLines - size));
  const endLine = startLine + size;
  const visible: VisibleInputLine[] = [];

  for (let index = startLine; index < endLine; index++) {
    const segment = segments[index]!;
    const onCursor = index === cursorLine;
    const shown = onCursor
      ? splitAtCursor(segment.text, at - segment.start)
      : { before: segment.text, after: '' };
    visible.push({ ...shown, cursor: onCursor });
  }

  return {
    lines: visible,
    startLine,
    endLine,
    totalLines,
    cursorLine,
  };
}

/** Move the cursor by visual lines in a wrapped prompt. */
export function moveCursorVisualLine(
  text: string,
  cursor: number,
  delta: number,
  width: number,
): number {
  const segments = promptSegments(text, width);
  const at = clampCursor(text, cursor);
  const current = segmentAt(segments, at);
  const target = Math.max(0, Math.min(segments.length - 1, current + delta));
  if (target === current) return at;

  const column = at - segments[current]!.start;
  const targetSegment = segments[target]!;
  return targetSegment.start + Math.min(column, targetSegment.end - targetSegment.start);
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
