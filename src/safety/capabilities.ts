import type { Capability } from '../core/types.js';
import type { PathSensitivity } from './paths.js';

export interface CommandCapabilityOptions {
  /** The command runs through sudo. */
  sudo?: boolean;
  /** The read-only proof found a destination outside the egress policy. */
  egress?: boolean;
  /** A sensitive path appears in the command line. */
  sensitiveRead?: boolean;
}

/**
 * Map a command onto composable capabilities. Execution itself is always
 * `exec`; the risk level travels separately in the policy request so the
 * policy can allow a proven read-only remote command and still ask before a
 * local command.
 */
export function commandCapabilities(
  options: CommandCapabilityOptions = {},
): Capability[] {
  const capabilities = new Set<Capability>(['exec']);
  if (options.sudo) capabilities.add('priv.escalate');
  if (options.egress) capabilities.add('net.egress');
  if (options.sensitiveRead) capabilities.add('fs.read.sensitive');
  return [...capabilities];
}

export function writeCapabilities(sensitivity: PathSensitivity, sudo = false): Capability[] {
  return [
    'write',
    ...(sensitivity === 'critical' ? (['fs.write.critical'] as const) : []),
    ...(sudo ? (['priv.escalate'] as const) : []),
  ];
}

export function readCapabilities(sensitivity: PathSensitivity): Capability[] {
  return sensitivity === 'sensitive' ? ['read', 'fs.read.sensitive'] : ['read'];
}
