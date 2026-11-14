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

/** Rows reserved for the answer chooser or custom-answer input. */
export function answerChoiceRows(optionCount: number, custom: boolean): number {
  if (optionCount === 0 || custom) return 1;
  return Math.min(optionCount + 1, 8);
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
