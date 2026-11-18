import { SAFE_COMMAND_PATTERNS } from '../config/defaults.js';
import type { RiskLevel, RiskRule } from '../config/types.js';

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

/** Split a shell command line into simple commands for read-only checks. Quote-aware but intentionally conservative. */
export function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let escaped = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if (ch === '&' || ch === '|') {
      const next = command[i + 1];
      if (next === ch) i++;
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

export class RiskClassifier {
  private readonly compiled: Array<{ rule: RiskRule; regex: RegExp }>;

  constructor(rules: RiskRule[]) {
    this.compiled = rules
      .filter((rule) => rule.enabled !== false)
      .map((rule) => ({
        rule,
        regex: new RegExp(rule.pattern, rule.flags ?? 'i'),
      }));
  }

  classify(command: string): RiskAssessment {
    const normalized = command.trim();
    if (!normalized) {
      return { level: 'read-only', description: 'Empty command', ruleId: 'empty', known: true };
    }
    let best: { rule: RiskRule; regex: RegExp } | undefined;
    for (const entry of this.compiled) {
      entry.regex.lastIndex = 0;
      if (entry.regex.test(normalized)) {
        if (!best || RANK[entry.rule.risk] > RANK[best.rule.risk]) best = entry;
      }
    }
    if (best) {
      return {
        level: best.rule.risk,
        ruleId: best.rule.id,
        description: best.rule.description,
        known: true,
        ...(best.rule.reason ? { reason: best.rule.reason } : {}),
      };
    }

    const segments = splitShellSegments(normalized);
    const allSafe = segments.length > 0 && segments.every((segment) => this.isReadOnlySegment(segment));
    if (allSafe) {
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
      reason: 'Unknown commands are conservatively treated as modifying.',
    };
  }

  private isReadOnlySegment(segment: string): boolean {
    const trimmed = segment.trim();
    if (!trimmed) return true;
    return SAFE_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
  }
}

