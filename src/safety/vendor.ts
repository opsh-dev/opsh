import type { TargetProfile } from '../core/profile.js';
import type { EgressOptions } from './egress.js';
import { isAllowedEgress, normalizeEgressHost } from './egress.js';
import type { RiskAssessment } from './risk.js';

/**
 * Vendor CLIs are not shells. opsh does not try to infer whether an IOS or
 * Junos command writes; it proves a small read-only grammar and asks for
 * everything else. A generic profile uses only the operator's allowlist.
 */

const IOS_DESTRUCTIVE =
  /^\s*(reload|write\s+(memory|erase)|erase|format|delete|factory-reset|conf(igure)?\s+(terminal|t)|no\s+)/i;

const JUNOS_DESTRUCTIVE =
  /^\s*(request\s+system\s+(reboot|halt|zeroize|power-off)|commit|rollback|load\s+|save\s+|delete\s+|set\s+|clear\s+|restart\s+)/i;

const IOS_SENSITIVE =
  /^\s*show\s+(?:run(?:ning-config)?|start(?:up-config)?|tech-support)\b/i;

const JUNOS_SENSITIVE =
  /^\s*(?:show\s+(?:configuration\b|\|\s*compare\b)|monitor\s+traffic\b)/i;

const NETWORK_VENDOR = /^\s*(ping|traceroute)\s+(\S+)/i;

/** IOS/Junos output pipes that write files instead of filtering what is shown. */
const VENDOR_PIPE_WRITE = /\|\s*(?:redirect|append|tee|save)\b|(?:^|[^<])>\s*\S/i;

function unproven(reason: string): RiskAssessment {
  return {
    level: 'modifying',
    description: 'Unrecognized vendor command (treated as modifying)',
    ruleId: 'unknown-vendor',
    known: false,
    reason,
  };
}

function allowedByOperator(command: string, prefixes: readonly string[]): boolean {
  const normalized = command.trim();
  return prefixes.some((prefix) => {
    const trimmed = prefix.trim();
    return trimmed.length > 0 && (normalized === trimmed || normalized.startsWith(`${trimmed} `));
  });
}

function readOnlyCommand(command: string, profile: TargetProfile): boolean {
  const normalized = command.trim();
  switch (profile.platform) {
    case 'ios':
      return /^(show\s+|dir(\s|$)|more\s+|ping\s+|traceroute\s+|terminal\s+(length|width)\s+\d+|who(\s|$))/i.test(
        normalized,
      );
    case 'junos':
      return /^(show\s+|ping\s+|traceroute\s+|monitor\s+traffic\b)/i.test(normalized);
    case 'generic':
      return allowedByOperator(normalized, profile.commandAllowlist);
    default:
      return false;
  }
}

export function classifyVendor(
  source: string,
  profile: TargetProfile,
  egress?: EgressOptions,
): RiskAssessment {
  const command = source.trim();
  if (!command) {
    return { level: 'read-only', description: 'Empty command', ruleId: 'empty', known: true };
  }
  if (profile.platform === 'ios' && IOS_DESTRUCTIVE.test(command)) {
    return {
      level: 'destructive',
      description: 'Destructive IOS command',
      ruleId: 'ios-destructive',
      known: true,
      reason: 'This IOS command reloads, erases, or rewrites device configuration.',
    };
  }
  if (profile.platform === 'junos' && JUNOS_DESTRUCTIVE.test(command)) {
    return {
      level: 'destructive',
      description: 'Destructive Junos command',
      ruleId: 'junos-destructive',
      known: true,
      reason: 'This Junos command commits, rolls back, or rewrites device configuration.',
    };
  }
  if ((profile.platform === 'ios' && IOS_SENSITIVE.test(command)) || (profile.platform === 'junos' && JUNOS_SENSITIVE.test(command))) {
    return {
      level: 'modifying',
      description: 'Configuration output may contain secrets',
      ruleId: 'vendor-sensitive-config',
      known: true,
      reason: 'Configuration output can contain passwords, keys, and community strings; review it before it reaches the model.',
    };
  }
  if (VENDOR_PIPE_WRITE.test(command)) {
    return {
      level: 'modifying',
      description: 'Vendor output pipe or redirection writes a file',
      ruleId: 'vendor-pipe-write',
      known: true,
      reason: 'redirect/append/tee/save pipes and > redirection create files on the device; review before running.',
    };
  }
  const network = NETWORK_VENDOR.exec(command);
  if (network && egress && egress.policy !== 'any') {
    const destination = normalizeEgressHost(network[2]!);
    if (destination && !isAllowedEgress(destination, egress)) {
      return {
        level: 'modifying',
        description: `Network egress to ${destination} is not in the inventory or safety.egressAllowlist`,
        ruleId: 'egress',
        known: true,
        reason: `This read-only command contacts ${destination}, which is not in the host inventory or safety.egressAllowlist.`,
      };
    }
  }
  if (/[;\r\n]|&&|`|\$\(/.test(command)) {
    return unproven('Vendor commands must be a single CLI line; separators and substitutions are not proven');
  }
  if (allowedByOperator(command, profile.commandAllowlist)) {
    return {
      level: 'read-only',
      description: 'Operator-approved vendor command',
      ruleId: 'vendor-allowlist',
      known: true,
    };
  }
  if (!readOnlyCommand(command, profile)) {
    return unproven(
      profile.platform === 'generic'
        ? 'No commandAllowlist prefix matched this generic device command'
        : `Not recognized as a read-only ${profile.platform.toUpperCase()} command`,
    );
  }
  return {
    level: 'read-only',
    description: 'Read-only vendor command',
    ruleId: 'safe-command',
    known: true,
  };
}
