import type { Capability } from '../core/types.js';
import type { ApprovalMode, RiskLevel } from '../config/types.js';

/**
 * A small, pure capability policy. It is the decision point in front of every
 * approval: `allow` runs, `deny` is a policy refusal, and `ask` goes to the
 * approver with any obligations (diff, snapshot, audit).
 *
 * The `plan`/`build` modes remain the single operator-facing switch; this
 * module only makes the capability rules behind them explicit and testable.
 */

export type PolicyOutcome = 'allow' | 'deny' | 'ask';
export type Obligation = 'diff' | 'snapshot' | 'audit';

export interface PolicyRequest {
  mode: ApprovalMode;
  /** Tool or action name, used only for diagnostics and future rule matching. */
  tool: string;
  capabilities: readonly Capability[];
  risk?: RiskLevel;
  hosts?: readonly string[];
  path?: string;
}

export interface PolicyDecision {
  outcome: PolicyOutcome;
  /** Stable rule id recorded in the audit log. */
  rule: string;
  reason?: string;
  obligations: readonly Obligation[];
  capabilities: readonly Capability[];
}

interface CapabilityRule {
  outcome: PolicyOutcome;
  rule: string;
  reason?: string;
  obligations?: readonly Obligation[];
}

const ALLOW_READ: CapabilityRule = { outcome: 'allow', rule: 'read.allow' };

const BUILD_RULES: Readonly<Record<Capability, CapabilityRule>> = {
  'exec.readonly': { outcome: 'allow', rule: 'readonly.allow' },
  'host.mutate': { outcome: 'ask', rule: 'mutation.ask' },
  'host.destroy': { outcome: 'ask', rule: 'mutation.destructive' },
  'fs.read': ALLOW_READ,
  'fs.read.sensitive': {
    outcome: 'ask',
    rule: 'read.sensitive',
    reason: 'The action reads a private key, credential, account database, or process secret.',
    obligations: ['audit'],
  },
  'fs.write': {
    outcome: 'ask',
    rule: 'write.ask',
    obligations: ['diff', 'snapshot'],
  },
  'fs.write.critical': {
    outcome: 'ask',
    rule: 'write.critical',
    reason: 'The path is system configuration, a boot file, an account database, or an executable.',
    obligations: ['diff', 'snapshot'],
  },
  'net.egress': {
    outcome: 'ask',
    rule: 'egress.ask',
    reason: 'The command contacts a destination outside the inventory, loopback, and egress allowlist.',
  },
  'priv.escalate': {
    outcome: 'ask',
    rule: 'privilege.ask',
    reason: 'The command requests root or elevated privileges.',
  },
  'local.read': { outcome: 'allow', rule: 'local.read' },
  'local.write': {
    outcome: 'ask',
    rule: 'local.write',
    obligations: ['diff', 'snapshot'],
  },
  'local.delete': {
    outcome: 'ask',
    rule: 'local.delete',
    reason: 'Deletes a file or directory in the local workspace.',
    obligations: ['audit'],
  },
  'local.exec': {
    outcome: 'ask',
    rule: 'local.exec',
    reason: 'Runs a command with your local user privileges; this is not sandboxed to the workspace.',
    obligations: ['audit'],
  },
  'local.transfer.up': {
    outcome: 'ask',
    rule: 'local.transfer.up',
    reason: 'A local file is being sent to a remote host.',
    obligations: ['audit'],
  },
  'local.transfer.down': {
    outcome: 'ask',
    rule: 'local.transfer.down',
    reason: 'A remote file is being brought into the local workspace.',
    obligations: ['audit'],
  },
};

const PLAN_BLOCKS = 'Plan mode blocks modifying and destructive commands. Switch to build mode to execute.';
const PLAN_BLOCKS_WRITE = 'Plan mode blocks file writes. Switch to build mode to write files.';

const PLAN_RULES: Readonly<Record<Capability, CapabilityRule>> = {
  'exec.readonly': { outcome: 'allow', rule: 'readonly.allow' },
  'host.mutate': { outcome: 'deny', rule: 'plan.mutation', reason: PLAN_BLOCKS },
  'host.destroy': { outcome: 'deny', rule: 'plan.mutation', reason: PLAN_BLOCKS },
  'fs.read': ALLOW_READ,
  'fs.read.sensitive': {
    outcome: 'ask',
    rule: 'read.sensitive',
    reason: 'Plan mode allows a sensitive read only with explicit approval.',
    obligations: ['audit'],
  },
  'fs.write': { outcome: 'deny', rule: 'plan.write', reason: PLAN_BLOCKS_WRITE },
  'fs.write.critical': { outcome: 'deny', rule: 'plan.write', reason: PLAN_BLOCKS_WRITE },
  'net.egress': {
    outcome: 'deny',
    rule: 'plan.egress',
    reason: 'Plan mode blocks network egress. Switch to build mode to allow it.',
  },
  'priv.escalate': {
    outcome: 'deny',
    rule: 'plan.privilege',
    reason: 'Plan mode blocks sudo and privilege escalation. Switch to build mode to use it.',
  },
  'local.read': { outcome: 'allow', rule: 'local.read' },
  'local.write': {
    outcome: 'deny',
    rule: 'plan.local.write',
    reason: 'Plan mode blocks local file writes. Switch to build mode to edit local files.',
  },
  'local.delete': {
    outcome: 'deny',
    rule: 'plan.local.delete',
    reason: 'Plan mode blocks local file changes. Switch to build mode to delete workspace files.',
  },
  'local.exec': {
    outcome: 'deny',
    rule: 'plan.local.exec',
    reason: 'Plan mode blocks local command execution. Switch to build mode to run local commands.',
  },
  'local.transfer.up': {
    outcome: 'deny',
    rule: 'plan.local.transfer',
    reason: 'Plan mode blocks uploads. Switch to build mode to transfer files.',
  },
  'local.transfer.down': {
    outcome: 'deny',
    rule: 'plan.local.transfer',
    reason: 'Plan mode blocks downloads. Switch to build mode to transfer files.',
  },
};

const RANK: Readonly<Record<PolicyOutcome, number>> = { allow: 1, ask: 2, deny: 3 };

export class PolicyEngine {
  evaluate(request: PolicyRequest): PolicyDecision {
    const rules = request.mode === 'plan' ? PLAN_RULES : BUILD_RULES;
    let outcome: PolicyOutcome | undefined;
    let rule = 'policy.empty';
    let reason: string | undefined;
    let obligationCount = 0;
    const obligations = new Set<Obligation>();

    for (const capability of request.capabilities) {
      const candidate = rules[capability];
      if (!candidate) continue;
      const candidateObligations = candidate.obligations ?? [];
      const stricter =
        !outcome ||
        RANK[candidate.outcome] > RANK[outcome] ||
        // For equal outcomes, more obligations win; a rule that explains why
        // it is stricter (such as a critical write) wins the remaining ties.
        (candidate.outcome === outcome &&
          (candidateObligations.length > obligationCount ||
            (candidateObligations.length === obligationCount &&
              !reason &&
              Boolean(candidate.reason))));
      if (stricter) {
        outcome = candidate.outcome;
        rule = candidate.rule;
        reason = candidate.reason;
        obligationCount = candidateObligations.length;
      }
      for (const obligation of candidateObligations) obligations.add(obligation);
    }

    if (!outcome) {
      // Fail closed: an action with no recognized capability is not auto-allowed.
      return {
        outcome: 'ask',
        rule: 'policy.empty',
        reason: 'No capability was proven for this action.',
        obligations: ['audit'],
        capabilities: [...request.capabilities],
      };
    }

    return {
      outcome,
      rule,
      ...(reason ? { reason } : {}),
      obligations: [...obligations],
      capabilities: [...request.capabilities],
    };
  }
}
