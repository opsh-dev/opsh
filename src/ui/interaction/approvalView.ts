import { panelWidth } from '../design.js';
import { wrappedWordLineCount } from '../input/promptText.js';
import type { ApprovalRequest } from '../../core/types.js';

export interface ApprovalViewport {
  /** Content width inside the detail box. */
  width: number;
  /** Content rows inside the detail box. */
  rows: number;
}

/** Width of an approval dialog inside a pane of `available` columns. */
export function approvalDialogWidth(available: number): number {
  return panelWidth(available);
}

/**
 * Content-sized approval dialog metrics. The dialog grows with its detail up
 * to the available height, then scrolls. Both the modal and the key handler
 * use these values so scrolling matches what is on screen.
 */
export function approvalDialogLayout(
  modalWidth: number,
  modalHeight: number,
  detailText: string,
  options: {
    editing?: boolean;
    multiHost?: boolean;
    answerRows?: number;
    subtitle?: boolean;
    /** One extra row for the typed-confirmation field. */
    confirmation?: boolean;
  } = {},
): { dialogWidth: number; viewport: ApprovalViewport; totalLines: number; maxScroll: number } {
  const dialogWidth = approvalDialogWidth(modalWidth);
  const viewportWidth = Math.max(10, dialogWidth - 8);
  const subtitleRows =
    options.subtitle !== undefined
      ? options.subtitle
        ? 1
        : 0
      : (options.editing ? 1 : 0) + (options.multiHost ? 1 : 0);
  const extraRows =
    subtitleRows + (options.answerRows ?? 0) + (options.confirmation ? 1 : 0);
  const maxRows = Math.max(1, modalHeight - 6 - extraRows);
  const totalLines = Math.max(1, wrappedWordLineCount(detailText, viewportWidth));
  const rows = Math.min(maxRows, totalLines);
  return {
    dialogWidth,
    viewport: { width: viewportWidth, rows },
    totalLines,
    maxScroll: Math.max(0, totalLines - rows),
  };
}

export const CUSTOM_ANSWER_LABEL = 'Type your own answer';

/** Total wrapped rows of every answer option plus the custom-answer row. */
export function answerChoiceLines(
  options: readonly string[],
  modalWidth: number,
): number {
  const width = Math.max(1, approvalDialogWidth(modalWidth) - 8);
  return options.reduce(
    (total, option) => total + wrappedWordLineCount(option, width),
    1,
  );
}

/**
 * Rows the chooser may use while leaving room for the question. With a known
 * option count the chooser shrinks to fit (plus the custom-answer row) and is
 * capped at half the dialog so a long question still gets a readable viewport.
 * `lines` lets a wrapped answer reserve enough rows to be readable.
 */
export function answerChoiceMaxRows(
  modalHeight: number,
  options: {
    editing?: boolean;
    multiHost?: boolean;
    choices?: number;
    subtitle?: boolean;
    lines?: number;
  } = {},
): number {
  const subtitleRows =
    options.subtitle !== undefined
      ? options.subtitle
        ? 1
        : 0
      : (options.editing ? 1 : 0) + (options.multiHost ? 1 : 0);
  const available = Math.max(1, modalHeight - 7 - subtitleRows);
  if (options.choices === undefined) return available;
  const requested = Math.max(1, options.choices + 1, options.lines ?? 0);
  const cap = Math.max(1, Math.floor((modalHeight - 6) / 2));
  return Math.min(available, requested, cap);
}

/** Text shown in the scrollable detail area. */
export function approvalDetailText(request: ApprovalRequest): string {
  return request.detail;
}
