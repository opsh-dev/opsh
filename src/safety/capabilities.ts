import type { Capability } from '../core/types.js';
import type { RiskLevel } from '../config/types.js';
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
 * Map the command classifier's coarse risk onto composable capabilities. The
 * policy engine then composes them: a sudo read is read + privilege, a
 * destructive command that reads a private key is destroy + sensitive read.
 */
export function commandCapabilities(
  risk: RiskLevel,
  options: CommandCapabilityOptions = {},
): Capability[] {
  const capabilities = new Set<Capability>();
  if (risk === 'read-only') capabilities.add('exec.readonly');
  else if (risk === 'destructive') capabilities.add('host.destroy');
  else capabilities.add('host.mutate');
  if (options.sudo) capabilities.add('priv.escalate');
  if (options.egress) capabilities.add('net.egress');
  if (options.sensitiveRead) capabilities.add('fs.read.sensitive');
  return [...capabilities];
}

export function writeCapabilities(sensitivity: PathSensitivity): Capability[] {
  return sensitivity === 'critical'
    ? ['fs.write', 'fs.write.critical']
    : ['fs.write'];
}

export function readCapabilities(sensitivity: PathSensitivity): Capability[] {
  return sensitivity === 'sensitive'
    ? ['fs.read', 'fs.read.sensitive']
    : ['fs.read'];
}
