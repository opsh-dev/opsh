import type { ApprovalProfile } from '../config/types.js';

export type ApprovalMode = 'read-only' | 'strict' | 'balanced' | 'trusted' | 'yolo';

export interface ApprovalModePreset {
  profile: ApprovalProfile;
  confirmMultiHost: boolean;
  planFirst: boolean;
  description: string;
}

export const APPROVAL_MODES: Record<ApprovalMode, ApprovalModePreset> = {
  'read-only': {
    profile: 'read-only',
    confirmMultiHost: false,
    planFirst: false,
    description:
      'Plan only: read-only diagnostics, no writes or mutating commands. Switch to another policy to execute.',
  },
  strict: {
    profile: 'strict',
    confirmMultiHost: true,
    planFirst: true,
    description: 'Ask before every command; confirm multi-host targets and require a plan.',
  },
  balanced: {
    profile: 'balanced',
    confirmMultiHost: true,
    planFirst: true,
    description: 'Auto-approve read-only commands; ask for modifications; confirm targets and require a plan.',
  },
  trusted: {
    profile: 'trusted',
    confirmMultiHost: false,
    planFirst: false,
    description: 'Auto-approve read-only and modifying commands; still ask for destructive commands.',
  },
  yolo: {
    profile: 'yolo',
    confirmMultiHost: false,
    planFirst: false,
    description: 'No approval prompts: run read-only, modifying, and destructive commands, writes, and multi-host targets automatically. Credentials still prompt.',
  },
};

export function isApprovalMode(value: string): value is ApprovalMode {
  return value in APPROVAL_MODES;
}
