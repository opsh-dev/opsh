export type RiskLevel = 'read-only' | 'modifying' | 'destructive';

export type ApprovalProfile = 'balanced' | 'strict' | 'read-only' | 'trusted' | 'yolo';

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

export interface ReconnectConfig {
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
  failFast: boolean;
  reconnect: ReconnectConfig;
  redactionPatterns: string[];
}

export type LlmProviderKind = 'anthropic' | 'openai' | 'openai-compatible';

export interface LlmModelConfig {
  id: string;
  label?: string;
  provider: LlmProviderKind;
  model: string;
  apiKeyEnv?: string;
  baseURL?: string;
  streamUsage?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
}

export interface LlmConfig {
  /** Legacy single-model fields are still accepted and form a "default" model when models is empty. */
  provider: LlmProviderKind;
  model: string;
  apiKeyEnv: string;
  baseURL?: string;
  active?: string;
  models: LlmModelConfig[];
  maxTokens: number;
  maxTokensPerTask: number;
  maxCostUsd: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  temperature: number;
}

export interface SshConfig {
  knownHostsFile: string;
  hostKeyPolicy: HostKeyPolicy;
  keepaliveIntervalMs: number;
  keepaliveCountMax: number;
  connectTimeoutMs: number;
}

export interface ApprovalConfig {
  profile: ApprovalProfile;
  autoApproveReadOnly: boolean;
  confirmMultiHost: boolean;
  planFirst: boolean;
}

export interface AuditConfig {
  enabled: boolean;
  path: string;
}

export interface UiConfig {
  color: boolean;
  /** Set the terminal tab/window title while the TUI is running. */
  terminalTitle: boolean;
  /** Show model reasoning in the transcript when the provider exposes it. */
  thinking: boolean;
}

export interface OpshConfig {
  app: AppConfig;
  llm: LlmConfig;
  ssh: SshConfig;
  approval: ApprovalConfig;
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
}

export interface LoadedConfig {
  config: OpshConfig;
  configFile: string;
  projectFile?: string;
  warnings: string[];
}
