import { DEFAULT_RISK_RULES } from '../config/defaults.js';
import type { RiskLevel, RiskRule, TargetPlatform } from '../config/types.js';
import { resolveTargetProfile, type TargetProfile } from '../core/profile.js';
import { findEgressViolation, type EgressOptions } from './egress.js';
import { classifyPowerShell } from './powershell.js';
import { whyNotReadOnly } from './readOnly.js';
import { classifyVendor } from './vendor.js';

export interface RiskAssessment {
  level: RiskLevel;
  ruleId?: string;
  description: string;
  reason?: string;
  /** False when the command fell through to the conservative default. */
  known: boolean;
}

const RANK: Record<RiskLevel, number> = { 'read-only': 0, modifying: 1, destructive: 2 };

export function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RANK[a] >= RANK[b] ? a : b;
}

/** The assessment with the highest risk; the first one wins on a tie. */
export function maxAssessment(assessments: RiskAssessment[]): RiskAssessment {
  const [first, ...rest] = assessments;
  if (!first) {
    return {
      level: 'read-only',
      description: 'No target',
      ruleId: 'empty',
      known: true,
    };
  }
  return rest.reduce(
    (best, next) => (RANK[next.level] > RANK[best.level] ? next : best),
    first,
  );
}

/** Built-in destructive rules that match a bare word, which also appears in log searches and listings. */
const BARE_WORD_RULES = new Set(['shutdown', 'disk-wipe']);

/** Redirections that discard or merge output, which built-in write rules should not report. */
const HARMLESS_REDIRECTION = /\d*>&\d|(?:\d*|&)>>?\s*\/dev\/null(?![\w./-])/g;

const BUILT_IN = new Map(DEFAULT_RISK_RULES.map((rule) => [rule.id, rule]));

/** Rules are copied to the user's rules directory, so identify built-ins by content. */
function isBuiltIn(rule: RiskRule): boolean {
  const builtIn = BUILT_IN.get(rule.id);
  return (
    builtIn !== undefined &&
    builtIn.pattern === rule.pattern &&
    builtIn.risk === rule.risk &&
    (builtIn.flags ?? 'i') === (rule.flags ?? 'i')
  );
}

export class RiskClassifier {
  private readonly compiled: Array<{ rule: RiskRule; regex: RegExp; builtIn: boolean }>;

  constructor(
    rules: RiskRule[],
    private readonly egress?: EgressOptions,
  ) {
    this.compiled = rules
      .filter((rule) => rule.enabled !== false)
      .map((rule) => ({
        rule,
        regex: new RegExp(rule.pattern, rule.flags ?? 'i'),
        builtIn: isBuiltIn(rule),
      }));
  }

  /**
   * A command line is read-only only when every command in it is proven so and
   * every network destination is allowed by the egress policy. That proof
   * overrides the built-in pattern rules that would misread it, except
   * destructive ones, and never overrides a rule the operator wrote.
   */
  classify(command: string, profile?: TargetProfile): RiskAssessment {
    const effective = profile ?? resolveTargetProfile(undefined);
    const normalized = command.trim();
    if (effective.classifier === 'none') {
      return {
        level: 'modifying',
        description: 'Unsupported target shell',
        ruleId: 'unsupported-shell',
        known: false,
        reason: `The ${effective.shell} shell has no classifier, so opsh cannot prove a command read-only.`,
      };
    }
    if (effective.classifier === 'powershell') {
      return classifyPowerShell(normalized, this.egress);
    }
    if (effective.classifier === 'vendor') {
      return classifyVendor(normalized, effective, this.egress);
    }
    const assessment = this.assess(normalized, effective.platform);
    if (assessment.level !== 'read-only' || !this.egress) return assessment;
    const destination = findEgressViolation(normalized, this.egress);
    if (!destination) return assessment;
    return {
      level: 'modifying',
      ruleId: 'egress',
      description: `Network egress to ${destination} is not in the inventory or safety.egressAllowlist`,
      reason: `This read-only command contacts ${destination}, which is not in the host inventory or safety.egressAllowlist.`,
      known: true,
    };
  }

  private assess(normalized: string, platform: TargetPlatform): RiskAssessment {
    if (!normalized) {
      return { level: 'read-only', description: 'Empty command', ruleId: 'empty', known: true };
    }
    const unproven = whyNotReadOnly(normalized, platform);
    const withoutDiscards = normalized.replace(HARMLESS_REDIRECTION, ' ');
    let best: RiskRule | undefined;
    for (const { rule, regex, builtIn } of this.compiled) {
      const modifyingBuiltIn = builtIn && rule.risk === 'modifying';
      if (unproven === undefined && builtIn && (modifyingBuiltIn || BARE_WORD_RULES.has(rule.id))) continue;
      regex.lastIndex = 0;
      if (!regex.test(modifyingBuiltIn ? withoutDiscards : normalized)) continue;
      if (!best || RANK[rule.risk] > RANK[best.risk]) best = rule;
    }
    if (best) {
      return {
        level: best.risk,
        ruleId: best.id,
        description: best.description,
        known: true,
        ...(best.reason ? { reason: best.reason } : {}),
      };
    }
    if (unproven === undefined) {
      return {
        level: 'read-only',
        description: 'Read-only command',
        ruleId: 'safe-command',
        known: true,
      };
    }
    return {
      level: 'modifying',
      description: 'Unrecognized command (treated as modifying)',
      ruleId: 'unknown-command',
      known: false,
      reason: unproven,
    };
  }
}
