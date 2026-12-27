import type { LlmConfig } from '../llm/config.js';
import type { ApprovalMode, RiskLevel } from '../schema/primitives.js';

export type { ApprovalMode, RiskLevel };

/** Destination policy for commands proven read-only. */
export type EgressPolicy = 'inventory' | 'allowlist' | 'any';

export type HostKeyPolicy = 'strict' | 'accept-new';

export type AuthMethod =
  | { type: 'agent' }
  | { type: 'key'; keyPath: string; passphraseEnv?: string }
  | { type: 'password' }
  | { type: 'keyboard-interactive' };

/** Remote operating system families opsh can target. */
export const TARGET_PLATFORMS = [
  'linux',
  'darwin',
  'freebsd',
  'windows',
  'esxi',
  'ios',
  'junos',
  'generic',
] as const;

export type TargetPlatform = (typeof TARGET_PLATFORMS)[number];

/** Host platform values, including the auto-detection sentinel. */
export const HOST_PLATFORMS = ['auto', ...TARGET_PLATFORMS] as const;

export type HostPlatform = (typeof HOST_PLATFORMS)[number];

/** Command language the remote side speaks. */
export const TARGET_SHELLS = ['sh', 'bash', 'powershell', 'cmd', 'vendor'] as const;

export type TargetShell = (typeof TARGET_SHELLS)[number];

export interface HostConfig {
  name: string;
  address: string;
  port: number;
  user: string;
  auth: AuthMethod;
  proxyJump?: string;
  /**
   * Local shell command whose standard input and output carry the connection.
   * Only `hosts.yaml` may set it; a project file cannot.
   */
  proxyCommand?: string;
  /** Name to look up in `known_hosts` instead of the address and port. */
  hostKeyAlias?: string;
  tags: string[];
  group?: string;
  connect?: 'eager' | 'lazy';
  /**
   * Remote operating system. `auto` detects it after connecting; omitted keeps
   * the historical Linux default for existing inventories.
   */
  platform?: HostPlatform;
  /** Remote command language. Defaults from the platform. */
  shell?: TargetShell;
  /**
   * Vendor profiles only: literal command prefixes that opsh may treat as
   * read-only. Everything else asks. Ignored for POSIX and Windows targets.
   */
  commandAllowlist?: string[];
}

interface ReconnectConfig {
  enabled: boolean;
  initialDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}

export interface AppConfig {
  connectMode: 'eager' | 'lazy';
  concurrency: number;
  commandTimeoutMs: number;
  /** Model/tool rounds per task; 0 disables the cap. */
  maxToolIterations: number;
  maxOutputBytes: number;
  /** Hard ceiling per stdout/stderr stream retained in memory and task history. */
  maxCaptureBytes: number;
  /** Aggregate characters of one tool result sent back to the model. */
  maxToolResultChars: number;
  /** Character budget for the in-task model message history. */
  maxContextChars: number;
  /** Recent tokens kept verbatim beside a compaction checkpoint. */
  compactionKeepTokens: number;
  /** Let the active model name a new session from its first message. */
  autoTitle: boolean;
  failFast: boolean;
  reconnect: ReconnectConfig;
  redactionPatterns: string[];
}

export interface SshConfig {
  knownHostsFile: string;
  hostKeyPolicy: HostKeyPolicy;
  keepaliveIntervalMs: number;
  keepaliveCountMax: number;
  connectTimeoutMs: number;
}

export interface ApprovalConfig {
  /** The mode fully defines approval, plan, target, and write behavior. */
  profile: ApprovalMode;
}

export interface SafetyConfig {
  /** Destination policy for commands proven read-only. */
  egress: EgressPolicy;
  /** Extra hostnames, globs, IPs, or IPv4 CIDRs allowed as destinations. */
  egressAllowlist: string[];
}

export interface AuditConfig {
  enabled: boolean;
  path: string;
  /** Flush each record to disk before the append resolves. */
  fsync?: boolean;
}

interface UiConfig {
  color: boolean;
  /** Set the terminal tab/window title while the TUI is running. */
  terminalTitle: boolean;
  /** Check GitHub Releases once at launch for a newer opsh version. */
  checkForUpdates: boolean;
}

/** Background daemon. See docs/DAEMON.md. */
export interface DaemonConfig {
  /** `auto`: the TUI and `opsh exec` use a running daemon; `never`: always run in-process. */
  use: 'auto' | 'never';
  /** Exit after this many minutes with no clients and no runs; 0 keeps it running. */
  idleTimeoutMinutes: number;
  /** Deny an approval or secret prompt after this many minutes with no client attached. */
  approvalTimeoutMinutes: number;
  /** Keep finished runs attachable for this many minutes. */
  retainRunsMinutes: number;
}

export interface OpshConfig {
  app: AppConfig;
  llm: LlmConfig;
  ssh: SshConfig;
  approval: ApprovalConfig;
  safety: SafetyConfig;
  audit: AuditConfig;
  ui: UiConfig;
  daemon: DaemonConfig;
}

export interface RiskRule {
  id: string;
  description: string;
  risk: RiskLevel;
  pattern: string;
  flags?: string;
  reason?: string;
  enabled?: boolean;
}

export interface HostsFile {
  version: number;
  hosts: HostConfig[];
  /** Persisted group order; empty groups live here until a host is assigned. */
  groups?: string[];
}

export interface LoadedConfig {
  config: OpshConfig;
  configFile: string;
  projectFile?: string;
  warnings: string[];
}
