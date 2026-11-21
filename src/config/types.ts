export type RiskLevel = 'read-only' | 'modifying' | 'destructive';

export type ApprovalMode = 'plan' | 'build';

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
  failFast: boolean;
  reconnect: ReconnectConfig;
  redactionPatterns: string[];
}

export type LlmProviderKind = 'anthropic' | 'openai' | 'openai-compatible' | 'openai-responses' | 'gemini';

export interface LlmModelConfig {
  id: string;
  label?: string;
  provider: LlmProviderKind;
  model: string;
  /** Named base URL / key / token-field defaults for common providers. */
  preset?: string;
  apiKeyEnv?: string;
  baseURL?: string;
  /** Send the key in this header instead of `Authorization: Bearer`. */
  apiKeyHeader?: string;
  /** Extra request headers. Values are sent as-is; keep secrets in apiKeyEnv. */
  headers?: Record<string, string>;
  streamUsage?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** `null` omits the temperature field (some reasoning models reject it). */
  temperature?: number | null;
  maxOutputTokens?: number;
  contextWindow?: number;
  supportsTools?: boolean;
  supportsVision?: boolean;
  supportsThinking?: boolean;
  /** Anthropic prompt caching. Defaults to the global llm.promptCaching. */
  promptCaching?: boolean;
  requestTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  retryMaxElapsedMs?: number;
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
  cacheReadCostPerMTok?: number;
  cacheWriteCostPerMTok?: number;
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
  cacheReadCostPerMTok?: number;
  cacheWriteCostPerMTok?: number;
  temperature: number;
  requestTimeoutMs: number;
  streamIdleTimeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  retryMaxElapsedMs: number;
  promptCaching: boolean;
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
