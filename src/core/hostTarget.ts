import {
  HOST_PLATFORMS,
  TARGET_SHELLS,
  type HostConfig,
  type HostPlatform,
  type TargetShell,
} from '../config/types.js';
import { defaultShellForHost } from './profile.js';

export const HOST_PLATFORM_OPTIONS = HOST_PLATFORMS;
export const HOST_SHELL_OPTIONS = TARGET_SHELLS;

const VENDOR_PLATFORMS = new Set<HostPlatform>(['ios', 'junos', 'generic']);

export function isVendorPlatform(platform: string | undefined): boolean {
  return VENDOR_PLATFORMS.has((platform ?? 'linux') as HostPlatform);
}

export function isAutoPlatform(platform: string | undefined): boolean {
  return (platform ?? 'linux') === 'auto';
}

/** Validate the target selectors shared by the CLI and the host form. */
export function validateHostTarget(platform: string, shell?: string): string | undefined {
  if (!HOST_PLATFORMS.includes(platform as HostPlatform)) {
    return `Platform must be ${HOST_PLATFORMS.join(', ')}.`;
  }
  if (shell && !TARGET_SHELLS.includes(shell as TargetShell)) {
    return `Shell must be ${TARGET_SHELLS.join(', ')}.`;
  }
  return undefined;
}

/** Split a comma-separated vendor allowlist and drop empty entries. */
export function parseCommandAllowlist(value: string | readonly string[] | undefined): string[] {
  const entries = typeof value === 'string' ? value.split(',') : (value ?? []);
  return entries.map((entry) => entry.trim()).filter(Boolean);
}

export type HostTargetFields = Pick<HostConfig, 'platform' | 'shell' | 'commandAllowlist'>;

export interface HostTargetInput {
  platform: HostPlatform;
  shell?: TargetShell;
  commandAllowlist?: readonly string[];
}

/**
 * Apply the persisted-field rules used by both the CLI and the host form:
 * omit `platform: linux`, omit a shell equal to the platform default, and keep
 * a command allowlist only for vendor profiles.
 */
export function normalizeHostTarget(input: HostTargetInput): HostTargetFields {
  const defaultShell = defaultShellForHost(input.platform);
  const allowlist = parseCommandAllowlist(input.commandAllowlist);
  return {
    ...(input.platform !== 'linux' ? { platform: input.platform } : {}),
    ...(input.shell && input.shell !== defaultShell ? { shell: input.shell } : {}),
    ...(isVendorPlatform(input.platform) && allowlist.length > 0
      ? { commandAllowlist: allowlist }
      : {}),
  };
}
