import stringWidth from 'string-width';
import { lineWidth, type RenderLine, type RenderSpan } from './renderLine.js';

export interface SelectionPoint {
  /** Row in the full transcript model, not the visible viewport. */
  line: number;
  /** Display column in that row. */
  column: number;
}

export interface SelectionRange {
  anchor: SelectionPoint;
  focus: SelectionPoint;
}

export interface NormalizedSelection {
  start: SelectionPoint;
  end: SelectionPoint;
}

/** A selection inside the prompt, measured in Unicode code points. */
export interface TextSelectionRange {
  anchor: number;
  focus: number;
}

export function normalizeTextSelection(selection: TextSelectionRange): {
  start: number;
  end: number;
} {
  return selection.anchor <= selection.focus
    ? { start: selection.anchor, end: selection.focus }
    : { start: selection.focus, end: selection.anchor };
}

export function extractTextSelection(text: string, selection: TextSelectionRange): string {
  const { start, end } = normalizeTextSelection(selection);
  const chars = Array.from(text);
  return chars
    .slice(Math.max(0, start), Math.max(0, Math.min(chars.length, end)))
    .join('');
}

export function normalizeSelection(selection: SelectionRange): NormalizedSelection {
  const { anchor, focus } = selection;
  if (anchor.line < focus.line || (anchor.line === focus.line && anchor.column <= focus.column)) {
    return { start: anchor, end: focus };
  }
  return { start: focus, end: anchor };
}

/** Append characters whose display columns overlap `[from, to)`. */
function copyableText(spans: readonly RenderSpan[], from: number, to: number): string {
  let column = 0;
  let text = '';
  for (const part of spans) {
    for (const character of part.text) {
      const characterWidth = stringWidth(character);
      if (!part.chrome && column < to && column + characterWidth > from) {
        text += character;
      }
      column += characterWidth;
    }
  }
  return text;
}

/**
 * The selected text as it was authored, not as it is wrapped on screen.
 * Soft-wrapped rows are joined without a newline and UI decoration is skipped,
 * which is the same behavior OpenCode gives its renderer selection.
 */
export function extractSelection(lines: readonly RenderLine[], selection: SelectionRange): string {
  const { start, end } = normalizeSelection(selection);
  let output = '';
  for (let index = start.line; index <= end.line && index < lines.length; index++) {
    if (index < 0) continue;
    const line = lines[index]!;
    const width = lineWidth(line);
    const from = index === start.line ? Math.max(0, Math.min(start.column, width)) : 0;
    const to = index === end.line ? Math.max(0, Math.min(end.column, width)) : width;
    if (index > start.line && !line.soft) output += '\n';
    let piece = copyableText(line.spans, from, to);
    // A soft-wrap boundary may keep the word separator on either row. Preserve
    // it when the next row continues this logical line; strip trailing visual
    // spaces when a real newline (or the end of the selection) follows.
    const continues = index < end.line && lines[index + 1]?.soft === true;
    if (!continues) piece = piece.replace(/[ \t]+$/, '');
    output += piece;
  }
  return output
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

/** Columns highlighted on one row, or undefined when the row is untouched. */
export function selectionColumns(
  selection: SelectionRange | undefined,
  line: number,
  width: number,
): [number, number] | undefined {
  if (!selection) return undefined;
  const { start, end } = normalizeSelection(selection);
  if (line < start.line || line > end.line) return undefined;
  const from = line === start.line ? start.column : 0;
  const to = line === end.line ? end.column : width;
  const clampedFrom = Math.max(0, Math.min(width, from));
  const clampedTo = Math.max(0, Math.min(width, to));
  if (clampedTo <= clampedFrom) return undefined;
  return [clampedFrom, clampedTo];
}

/** Split a row into styled runs with the selected columns inverted. */
export function highlightLine(
  line: RenderLine,
  from: number,
  to: number,
): RenderSpan[] {
  const out: RenderSpan[] = [];
  let column = 0;
  for (const part of line.spans) {
    if (part.chrome) {
      out.push({ ...part });
      column += stringWidth(part.text);
      continue;
    }
    let run = '';
    let selected = false;
    const flush = (): void => {
      if (!run) return;
      out.push(selected ? { ...part, text: run, inverse: true } : { ...part, text: run });
      run = '';
    };
    for (const character of part.text) {
      const characterWidth = stringWidth(character);
      const isSelected = column < to && column + characterWidth > from;
      if (run && isSelected !== selected) flush();
      selected = isSelected;
      run += character;
      column += characterWidth;
    }
    flush();
  }
  return out;
}
