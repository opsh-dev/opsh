import type { ApprovalMode } from '../config/types.js';

export type { ApprovalMode };

export interface ApprovalModePreset {
  description: string;
  /** Plan mode blocks every mutating command and file write. */
  readOnly: boolean;
}

/**
 * The mode is the single source of truth for approval behavior. There are no
 * separate config switches for command approval.
 */
export const APPROVAL_MODES: Record<ApprovalMode, ApprovalModePreset> = {
  plan: {
    description: 'Plan only: read-only diagnostics, no writes or mutating commands.',
    readOnly: true,
  },
  build: {
    description: 'Execute changes: ask before every modification or write.',
    readOnly: false,
  },
};

/** Modes exposed by /policy, in display order. */
export const APPROVAL_MODE_ORDER: readonly ApprovalMode[] = ['plan', 'build'];

export function isApprovalMode(value: string): value is ApprovalMode {
  return Object.hasOwn(APPROVAL_MODES, value);
}
