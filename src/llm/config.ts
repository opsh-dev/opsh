export const LLM_PROVIDER_KINDS = [
  'anthropic',
  'openai',
  'openai-compatible',
  'openai-responses',
  'gemini',
] as const;
export type LlmProviderKind = (typeof LLM_PROVIDER_KINDS)[number];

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
  /** Cumulative task cost cap; 0 disables it. */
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
