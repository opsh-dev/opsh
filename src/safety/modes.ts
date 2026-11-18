import type { ApprovalMode } from '../config/types.js';

export type { ApprovalMode };

export type ApprovalAsk = 'modifications' | 'destructive' | 'none';
export type WriteApproval = 'block' | 'ask' | 'auto';

export interface ApprovalModePreset {
  description: string;
  /** Which command risks prompt. `destructive` also asks for unknown commands. */
  ask: ApprovalAsk;
  /** Read-only mode blocks every mutating command and file write. */
  readOnly: boolean;
  writeApproval: WriteApproval;
  /** Confirm the resolved host list before a multi-host task. */
  multiHostConfirmation: boolean;
  /** Require an approved plan before run/write on a multi-host target. */
  planFirst: boolean;
}

/**
 * The mode is the single source of truth for approval behavior. There are no
 * separate config switches for read-only commands, target confirmation, or plans.
 */
export const APPROVAL_MODES: Record<ApprovalMode, ApprovalModePreset> = {
  'read-only': {
    description: 'Plan only: read-only diagnostics, no writes or mutating commands.',
    ask: 'modifications',
    readOnly: true,
    writeApproval: 'block',
    multiHostConfirmation: false,
    planFirst: false,
  },
  standard: {
    description: 'Auto-approve read-only commands; ask before every change.',
    ask: 'modifications',
    readOnly: false,
    writeApproval: 'ask',
    multiHostConfirmation: true,
    planFirst: true,
  },
  trusted: {
    description: 'Auto-approve known routine changes; ask for destructive or unknown commands.',
    ask: 'destructive',
    readOnly: false,
    writeApproval: 'ask',
    multiHostConfirmation: true,
    planFirst: false,
  },
  unsafe: {
    description: 'No approval prompts or target confirmation. Credentials still prompt.',
    ask: 'none',
    readOnly: false,
    writeApproval: 'auto',
    multiHostConfirmation: false,
    planFirst: false,
  },
};

/** Modes exposed by /policy. */
export const VISIBLE_APPROVAL_MODES: readonly ApprovalMode[] = [
  'read-only',
  'standard',
  'trusted',
  'unsafe',
];

export function isApprovalMode(value: string): value is ApprovalMode {
  return value in APPROVAL_MODES;
}

export function isVisibleApprovalMode(value: string): value is ApprovalMode {
  return VISIBLE_APPROVAL_MODES.includes(value as ApprovalMode);
}
