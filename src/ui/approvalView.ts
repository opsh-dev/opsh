import { wrappedLineCount } from './input.js';
import type { ApprovalRequest } from '../core/types.js';

export interface ApprovalViewport {
  /** Content width inside the detail box. */
  width: number;
  /** Content rows inside the detail box. */
  rows: number;
}

/** Widest approval dialog, leaving room for the sidebar and outer margins. */
const MAX_APPROVAL_WIDTH = 88;

/** Width of an approval dialog inside a pane of `available` columns. */
export function approvalDialogWidth(available: number): number {
  return Math.min(MAX_APPROVAL_WIDTH, Math.max(12, available - 4));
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
  options: { editing?: boolean; multiHost?: boolean; answerRows?: number } = {},
): { dialogWidth: number; viewport: ApprovalViewport; totalLines: number; maxScroll: number } {
  const dialogWidth = approvalDialogWidth(modalWidth);
  const viewportWidth = Math.max(10, dialogWidth - 8);
  const extraRows =
    (options.editing ? 1 : 0) + (options.multiHost ? 1 : 0) + (options.answerRows ?? 0);
  const maxRows = Math.max(1, modalHeight - 6 - extraRows);
  const totalLines = Math.max(1, wrappedLineCount(detailText, viewportWidth));
  const rows = Math.min(maxRows, totalLines);
  return {
    dialogWidth,
    viewport: { width: viewportWidth, rows },
    totalLines,
    maxScroll: Math.max(0, totalLines - rows),
  };
}

export const CUSTOM_ANSWER_LABEL = 'Type your own answer';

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

/** Text shown in the scrollable detail area. */
export function approvalDetailText(request: ApprovalRequest): string {
  return request.detail;
}
