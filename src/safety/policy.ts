import type { Capability, OperationScope } from '../core/types.js';
import type { ApprovalMode, RiskLevel } from '../config/types.js';

/**
 * A small, pure capability policy. It is the decision point in front of every
 * approval: `allow` runs, `deny` is a policy refusal, and `ask` goes to the
 * approver with any obligations (diff, snapshot, audit).
 *
 * The `plan`/`build` modes remain the single operator-facing switch; this
 * module only makes the capability rules behind them explicit and testable.
 * Execution is always the generic `exec` capability; scope and risk decide
 * whether it is allowed, denied, or asks.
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
  scope: OperationScope;
  /** A local command proven to read only ordinary workspace files. */
  contained?: boolean;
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

type StaticCapability = Exclude<Capability, 'exec'>;

/** Root changes what a proven read can see, not what it does; sensitive paths still ask. */
const SUDO_READ: CapabilityRule = { outcome: 'allow', rule: 'privilege.readonly.allow' };

const ALLOW_READ: CapabilityRule = { outcome: 'allow', rule: 'read.allow' };

const BUILD_RULES: Readonly<Record<StaticCapability, CapabilityRule>> = {
  read: ALLOW_READ,
  'fs.read.sensitive': {
    outcome: 'ask',
    rule: 'read.sensitive',
    reason: 'The action reads a private key, credential, account database, or process secret.',
    obligations: ['audit'],
  },
  write: {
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
  delete: {
    outcome: 'ask',
    rule: 'delete.ask',
    reason: 'Deletes a file or directory.',
    obligations: ['audit'],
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

const PLAN_BLOCKS =
  'Plan mode blocks modifying and destructive commands. Switch to build mode to execute.';
const PLAN_BLOCKS_WRITE = 'Plan mode blocks file changes. Switch to build mode to change files.';

const PLAN_RULES: Readonly<Record<StaticCapability, CapabilityRule>> = {
  read: ALLOW_READ,
  'fs.read.sensitive': {
    outcome: 'ask',
    rule: 'read.sensitive',
    reason: 'Plan mode allows a sensitive read only with explicit approval.',
    obligations: ['audit'],
  },
  write: { outcome: 'deny', rule: 'plan.write', reason: PLAN_BLOCKS_WRITE },
  'fs.write.critical': { outcome: 'deny', rule: 'plan.write', reason: PLAN_BLOCKS_WRITE },
  delete: { outcome: 'deny', rule: 'plan.delete', reason: PLAN_BLOCKS_WRITE },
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

/** Execution rules depend on scope and risk, not on the tool name. */
function execRule(request: PolicyRequest): CapabilityRule {
  const risk = request.risk ?? 'modifying';
  if (request.tool.startsWith('mcp:')) {
    if (request.mode === 'plan') {
      return {
        outcome: 'deny',
        rule: 'plan.mcp',
        reason: 'Plan mode blocks MCP tools unless the operator explicitly marked them read-only. Switch to build mode to run them.',
      };
    }
    return {
      outcome: 'ask',
      rule: 'mcp.ask',
      reason: 'MCP tools are external integrations and require approval by default.',
      obligations: ['audit'],
    };
  }
  if (request.mode === 'plan') {
    if (request.scope === 'local') {
      return {
        outcome: 'deny',
        rule: 'plan.local.exec',
        reason: 'Plan mode blocks local command execution. Switch to build mode to run local commands.',
      };
    }
    if (request.scope === 'remote' && risk === 'read-only') {
      return { outcome: 'allow', rule: 'exec.readonly.allow' };
    }
    return { outcome: 'deny', rule: 'plan.mutation', reason: PLAN_BLOCKS };
  }
  if (request.scope === 'local') {
    if (risk === 'read-only' && request.contained) {
      return { outcome: 'allow', rule: 'local.exec.readonly.allow' };
    }
    return {
      outcome: 'ask',
      rule: 'local.exec.ask',
      reason: 'Runs a command with your local user privileges; this is not sandboxed to the workspace.',
      obligations: ['audit'],
    };
  }
  if (request.scope === 'remote' && risk === 'read-only') {
    return { outcome: 'allow', rule: 'exec.readonly.allow' };
  }
  if (request.scope === 'remote') {
    return risk === 'destructive'
      ? {
          outcome: 'ask',
          rule: 'exec.destroy.ask',
          reason: 'Destructive command.',
          obligations: ['audit'],
        }
      : { outcome: 'ask', rule: 'exec.mutate.ask', obligations: ['audit'] };
  }
  return {
    outcome: 'ask',
    rule: 'exec.scope.ask',
    reason: 'Execution scope is not a local workspace or remote target set.',
    obligations: ['audit'],
  };
}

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
      const candidate =
        capability === 'exec'
          ? execRule(request)
          : capability === 'priv.escalate' && request.scope === 'remote' && request.risk === 'read-only'
            ? SUDO_READ
            : rules[capability as StaticCapability];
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
