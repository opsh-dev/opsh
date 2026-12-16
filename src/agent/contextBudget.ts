import { SUMMARY_CHAR_LIMIT } from '../schema/session.js';

/** Approximately 12k tokens, leaving room for the new prompt and the response. */
export const CONTEXT_CHAR_BUDGET = 48_000;
/** Actions included in the compact model-facing turn summary. */
export const MAX_ACTIONS = 12;
export const ACTION_OUTPUT_CHARS = 600;
/** Bound one task's model-facing history; older output is shortened first. */
export const TURN_MESSAGE_BUDGET = 60_000;

/** Keep the start of a value within a character budget. */
export function clipText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1))}…`;
}

/** Keep the end of a rolling summary within the persisted budget. */
export function boundSummaryTail(text: string, limit = SUMMARY_CHAR_LIMIT): string {
  return text.length > limit ? text.slice(-limit) : text;
}

/** Truncate a model-written summary with an explicit marker. */
export function clipSummary(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n[summary truncated]` : text;
}
