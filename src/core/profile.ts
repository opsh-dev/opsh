import type { HostConfig, HostPlatform, TargetPlatform, TargetShell } from '../config/types.js';

/**
 * The remote side is not one language. A target profile names the operating
 * system family, the command language opsh will send, and the capabilities the
 * engine may rely on. Every classifier, execution wrapper, file tool, prompt,
 * and audit entry resolves the profile for its host instead of assuming Linux.
 */
export type TargetFamily = 'posix' | 'windows' | 'vendor' | 'unknown';

/** How a command line is proven read-only. `none` fails closed for execution. */
export type ClassifierKind = 'posix' | 'powershell' | 'vendor' | 'none';

export interface TargetProfile {
  platform: TargetPlatform;
  shell: TargetShell;
  family: TargetFamily;
  classifier: ClassifierKind;
  /** The engine may send commands through the profile's execution wrapper. */
  supportsExec: boolean;
  supportsSudo: boolean;
  /** SFTP reports meaningful mode/uid/gid and supports POSIX metadata preservation. */
  supportsPosixMetadata: boolean;
  supportsSftp: boolean;
  /** Vendor profiles: literal prefixes the operator declared read-only. */
  commandAllowlist: readonly string[];
  /**
   * False when the host asked for auto-detection but it has not succeeded.
   * An unresolved profile never proves a command or file operation.
   */
  resolved: boolean;
}

interface PlatformDefaults {
  shell: TargetShell;
  family: TargetFamily;
  classifier: ClassifierKind;
  supportsSudo: boolean;
  supportsPosixMetadata: boolean;
  supportsSftp: boolean;
}

const PLATFORMS: Record<TargetPlatform, PlatformDefaults> = {
  linux: {
    shell: 'sh',
    family: 'posix',
    classifier: 'posix',
    supportsSudo: true,
    supportsPosixMetadata: true,
    supportsSftp: true,
  },
  darwin: {
    shell: 'sh',
    family: 'posix',
    classifier: 'posix',
    supportsSudo: true,
    supportsPosixMetadata: true,
    supportsSftp: true,
  },
  freebsd: {
    shell: 'sh',
    family: 'posix',
    classifier: 'posix',
    supportsSudo: true,
    supportsPosixMetadata: true,
    supportsSftp: true,
  },
  esxi: {
    shell: 'sh',
    family: 'posix',
    classifier: 'posix',
    supportsSudo: false,
    supportsPosixMetadata: true,
    supportsSftp: true,
  },
  windows: {
    shell: 'powershell',
    family: 'windows',
    classifier: 'powershell',
    supportsSudo: false,
    supportsPosixMetadata: false,
    supportsSftp: true,
  },
  ios: {
    shell: 'vendor',
    family: 'vendor',
    classifier: 'vendor',
    supportsSudo: false,
    supportsPosixMetadata: false,
    supportsSftp: false,
  },
  junos: {
    shell: 'vendor',
    family: 'vendor',
    classifier: 'vendor',
    supportsSudo: false,
    supportsPosixMetadata: false,
    supportsSftp: false,
  },
  generic: {
    shell: 'vendor',
    family: 'vendor',
    classifier: 'vendor',
    supportsSudo: false,
    supportsPosixMetadata: false,
    supportsSftp: false,
  },
};

const SHELL_FAMILY: Record<TargetShell, TargetFamily> = {
  sh: 'posix',
  bash: 'posix',
  powershell: 'windows',
  cmd: 'windows',
  vendor: 'vendor',
};

const SHELL_CLASSIFIER: Record<TargetShell, ClassifierKind> = {
  sh: 'posix',
  bash: 'posix',
  powershell: 'powershell',
  // cmd.exe has no classifier yet: fail closed rather than misread it as POSIX.
  cmd: 'none',
  vendor: 'vendor',
};

export const PLATFORM_LABELS: Record<TargetPlatform, string> = {
  linux: 'Linux',
  darwin: 'macOS',
  freebsd: 'FreeBSD',
  windows: 'Windows',
  esxi: 'VMware ESXi',
  ios: 'Cisco IOS',
  junos: 'Juniper Junos',
  generic: 'Generic device',
};

const UNRESOLVED_PROFILE: TargetProfile = {
  platform: 'linux',
  shell: 'sh',
  family: 'unknown',
  classifier: 'none',
  supportsExec: false,
  supportsSudo: false,
  supportsPosixMetadata: false,
  supportsSftp: false,
  commandAllowlist: [],
  resolved: false,
};

function buildProfile(
  platform: TargetPlatform,
  shell: TargetShell,
  commandAllowlist: readonly string[],
): TargetProfile {
  const defaults = PLATFORMS[platform] ?? PLATFORMS.linux;
  const family = SHELL_FAMILY[shell] ?? defaults.family;
  const classifier = SHELL_CLASSIFIER[shell] ?? defaults.classifier;
  // Privilege and metadata follow the OS family and the language that actually
  // runs: PowerShell on a Linux host does not use sudo -S or POSIX chmod, and a
  // POSIX shell on Windows does not gain Linux ownership semantics.
  const supportsSudo = family === 'posix' && platform !== 'esxi' && platform !== 'windows';
  return {
    platform,
    shell,
    family,
    classifier,
    supportsExec: classifier !== 'none',
    supportsSudo,
    supportsPosixMetadata: family === 'posix' && platform !== 'windows',
    supportsSftp: family !== 'vendor' && defaults.supportsSftp,
    commandAllowlist,
    resolved: true,
  };
}

/** Resolve the effective profile for a host; an unset platform keeps Linux behavior. */
export function resolveTargetProfile(
  host: Pick<
    HostConfig,
    'platform' | 'shell' | 'commandAllowlist' | 'resolvedPlatform' | 'resolvedShell'
  > | undefined,
): TargetProfile {
  if (host?.platform === 'auto') {
    if (!host.resolvedPlatform) return UNRESOLVED_PROFILE;
    const shell = host.shell ?? host.resolvedShell ?? PLATFORMS[host.resolvedPlatform].shell;
    return buildProfile(host.resolvedPlatform, shell, host.commandAllowlist ?? []);
  }
  const platform = host?.platform ?? 'linux';
  const defaults = PLATFORMS[platform] ?? PLATFORMS.linux;
  const shell = host?.shell ?? defaults.shell;
  return buildProfile(platform, shell, host?.commandAllowlist ?? []);
}

export function profileLabel(profile: TargetProfile): string {
  if (!profile.resolved) return 'Auto (not detected)';
  return `${PLATFORM_LABELS[profile.platform]} (${profile.shell})`;
}

/** Default shell for a concrete platform, shown when the host form selects an OS. */
export function defaultShellFor(platform: TargetPlatform): TargetShell {
  return PLATFORMS[platform]?.shell ?? 'sh';
}

/** Default shell for a host platform; `auto` has no default until detection. */
export function defaultShellForHost(platform: HostPlatform): TargetShell | undefined {
  return platform === 'auto' ? undefined : defaultShellFor(platform);
}

/** Stable key used to refuse a single command that mixes incompatible shells. */
export function profileKey(profile: TargetProfile): string {
  return profile.resolved ? `${profile.platform}:${profile.shell}` : 'auto:unresolved';
}

export function profileFamilies(profiles: TargetProfile[]): Set<TargetFamily> {
  return new Set(profiles.map((profile) => profile.family));
}

/**
 * One command string cannot mean the same thing in sh, PowerShell, and a
 * vendor CLI. Callers refuse a target set that mixes families instead of
 * silently sending POSIX syntax to a router.
 */
export function mixedFamilyError(profiles: TargetProfile[]): string | undefined {
  const families = profileFamilies(profiles);
  if (families.size <= 1) return undefined;
  const labels = [...new Set(profiles.map(profileLabel))].sort().join(', ');
  return `This operation targets mixed command languages (${labels}). Split it into one call per platform family.`;
}

export function profileForHostName(
  hostName: string,
  hosts: readonly HostConfig[],
): TargetProfile {
  return resolveTargetProfile(hosts.find((host) => host.name === hostName));
}
