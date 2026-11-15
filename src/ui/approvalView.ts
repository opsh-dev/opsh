import wrapAnsi from 'wrap-ansi';
import { wrappedTextWindow, type WrappedTextWindow } from './input.js';
import type { ApprovalRequest } from '../core/types.js';

export interface ApprovalViewport {
  /** Content width inside the detail box. */
  width: number;
  /** Content rows inside the detail box. */
  rows: number;
}

/**
 * Detail box dimensions inside the approval modal. `modalWidth`/`modalHeight`
 * are the dimensions passed to the Modal component.
 */
export function approvalViewport(
  modalWidth: number,
  modalHeight: number,
  options: { editing?: boolean; multiHost?: boolean; answerRows?: number } = {},
): ApprovalViewport {
  const extraRows =
    (options.editing ? 1 : 0) + (options.multiHost ? 1 : 0) + (options.answerRows ?? 0);
  return {
    width: Math.max(10, modalWidth - 8),
    rows: Math.max(1, modalHeight - 6 - extraRows),
  };
}

export const CUSTOM_ANSWER_LABEL = 'Type your own answer';

export interface AnswerChoiceItem {
  label: string;
  /** Index in the original option list; the custom entry is the last index. */
  index: number;
}

export interface AnswerChoiceLayout {
  items: AnswerChoiceItem[];
  /** First visible choice index. */
  start: number;
  /** Total rendered rows for the visible window. */
  rows: number;
  /** Number of choices including the custom entry. */
  total: number;
}

/** Maximum rows the chooser may use while leaving at least one detail row. */
export function answerChoiceMaxRows(
  modalHeight: number,
  options: { editing?: boolean; multiHost?: boolean } = {},
): number {
  return Math.max(
    1,
    modalHeight - 7 - (options.editing ? 1 : 0) - (options.multiHost ? 1 : 0),
  );
}

/**
 * Build a height-aware window of answer choices. Choices wrap at `width`, and
 * the selected choice is always included even when the rest of the list is
 * windowed.
 */
export function answerChoiceLayout(
  options: readonly string[],
  custom: boolean,
  selected: number,
  width: number,
  maxRows: number,
): AnswerChoiceLayout {
  if (custom || options.length === 0) {
    return { items: [], start: 0, rows: 1, total: 0 };
  }

  const labels = [...options, CUSTOM_ANSWER_LABEL];
  const textWidth = Math.max(1, Math.trunc(width));
  // Use the same wrap-ansi options as Ink's default `wrap` mode so the
  // measured height matches what is rendered.
  const heights = labels.map(
    (label) => wrapAnsi(`  ${label}`, textWidth, { trim: false, hard: true }).split('\n').length,
  );
  const selectedIndex = Math.max(0, Math.min(selected, labels.length - 1));
  let start = selectedIndex;
  let end = selectedIndex + 1;
  let rows = heights[selectedIndex]!;

  while (rows < maxRows) {
    const before = start > 0 ? heights[start - 1]! : undefined;
    const after = end < labels.length ? heights[end]! : undefined;
    const canBefore = before !== undefined && rows + before <= maxRows;
    const canAfter = after !== undefined && rows + after <= maxRows;
    if (!canBefore && !canAfter) break;
    if (canAfter && (!canBefore || after! <= before!)) {
      rows += after!;
      end++;
    } else if (canBefore) {
      rows += before!;
      start--;
    }
  }

  return {
    items: labels.slice(start, end).map((label, offset) => ({
      label,
      index: start + offset,
    })),
    start,
    rows: Math.min(rows, maxRows),
    total: labels.length,
  };
}

/** Build the wrapped detail window for the decide, answer, or edit view. */
export function approvalWindow(
  text: string,
  viewport: ApprovalViewport,
  options: { cursor?: number; top?: number } = {},
): WrappedTextWindow {
  return wrappedTextWindow(text, viewport.width, viewport.rows, options);
}

/** Text shown in the scrollable detail area. */
export function approvalDetailText(request: ApprovalRequest): string {
  return request.detail;
}
