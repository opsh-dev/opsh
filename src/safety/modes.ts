import type { ApprovalMode } from '../config/types.js';

export type { ApprovalMode };

export interface ApprovalModePreset {
  description: string;
  /** Plan mode blocks every mutating command and file write. */
  readOnly: boolean;
  /** Confirm the resolved host list before a multi-host task. */
  multiHostConfirmation: boolean;
}

/**
 * The mode is the single source of truth for approval behavior. There are no
 * separate config switches for read-only commands or target confirmation.
 */
export const APPROVAL_MODES: Record<ApprovalMode, ApprovalModePreset> = {
  plan: {
    description: 'Plan only: read-only diagnostics, no writes or mutating commands.',
    readOnly: true,
    multiHostConfirmation: false,
  },
  build: {
    description: 'Execute changes: ask before every modification, write, or multi-host target.',
    readOnly: false,
    multiHostConfirmation: true,
  },
};

/** Modes exposed by /policy, in display order. */
export const APPROVAL_MODE_ORDER: readonly ApprovalMode[] = ['plan', 'build'];

export function isApprovalMode(value: string): value is ApprovalMode {
  return Object.hasOwn(APPROVAL_MODES, value);
}
