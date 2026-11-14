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
