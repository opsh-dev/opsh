import type { LlmConfig } from '../llm/config.js';

export type RiskLevel = 'read-only' | 'modifying' | 'destructive';

export type ApprovalMode = 'plan' | 'build';

/** Destination policy for commands proven read-only. */
export type EgressPolicy = 'inventory' | 'allowlist' | 'any';

export type HostKeyPolicy = 'strict' | 'accept-new';

export type AuthMethod =
  | { type: 'agent' }
  | { type: 'key'; keyPath: string; passphraseEnv?: string }
  | { type: 'password' }
  | { type: 'keyboard-interactive' };

export interface HostConfig {
  name: string;
  address: string;
  port: number;
  user: string;
  auth: AuthMethod;
  proxyJump?: string;
  tags: string[];
  group?: string;
  connect?: 'eager' | 'lazy';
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
  confirmThreshold: number;
  commandTimeoutMs: number;
  maxToolIterations: number;
  maxOutputBytes: number;
  /** Hard ceiling per stdout/stderr stream retained in memory and task history. */
  maxCaptureBytes: number;
  /** Aggregate characters of one tool result sent back to the model. */
  maxToolResultChars: number;
  /** Character budget for the in-task model message history. */
  maxContextChars: number;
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
}

interface UiConfig {
  color: boolean;
  /** Set the terminal tab/window title while the TUI is running. */
  terminalTitle: boolean;
}

export interface OpshConfig {
  app: AppConfig;
  llm: LlmConfig;
  ssh: SshConfig;
  approval: ApprovalConfig;
  safety: SafetyConfig;
  audit: AuditConfig;
  ui: UiConfig;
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
