import type { LlmConfig, LlmModelConfig } from '../config/types.js';

/** Defaults filled in when a model names a preset. Model fields always win. */
export interface ProviderPreset {
  baseURL?: string;
  apiKeyEnv?: string;
  apiKeyHeader?: string;
  headers?: Record<string, string>;
  streamUsage?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  supportsTools?: boolean;
  supportsThinking?: boolean;
}

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  openrouter: {
    baseURL: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    headers: { 'X-Title': 'opsh' },
  },
  deepseek: {
    baseURL: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    supportsThinking: true,
  },
  groq: {
    baseURL: 'https://api.groq.com/openai/v1',
    apiKeyEnv: 'GROQ_API_KEY',
  },
  mistral: {
    baseURL: 'https://api.mistral.ai/v1',
    apiKeyEnv: 'MISTRAL_API_KEY',
  },
  xai: {
    baseURL: 'https://api.x.ai/v1',
    apiKeyEnv: 'XAI_API_KEY',
  },
  together: {
    baseURL: 'https://api.together.xyz/v1',
    apiKeyEnv: 'TOGETHER_API_KEY',
  },
  deepinfra: {
    baseURL: 'https://api.deepinfra.com/v1/openai',
    apiKeyEnv: 'DEEPINFRA_API_KEY',
  },
  perplexity: {
    baseURL: 'https://api.perplexity.ai',
    apiKeyEnv: 'PERPLEXITY_API_KEY',
  },
  fireworks: {
    baseURL: 'https://api.fireworks.ai/inference/v1',
    apiKeyEnv: 'FIREWORKS_API_KEY',
  },
  cerebras: {
    baseURL: 'https://api.cerebras.ai/v1',
    apiKeyEnv: 'CEREBRAS_API_KEY',
  },
  ollama: {
    baseURL: 'http://127.0.0.1:11434/v1',
    streamUsage: false,
  },
  vllm: {
    baseURL: 'http://127.0.0.1:8000/v1',
  },
  lmstudio: {
    baseURL: 'http://127.0.0.1:1234/v1',
    streamUsage: false,
  },
  gemini: {
    apiKeyEnv: 'GEMINI_API_KEY',
    supportsTools: true,
    supportsThinking: true,
  },
  'gemini-compatible': {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKeyEnv: 'GEMINI_API_KEY',
  },
  'azure-openai': {
    apiKeyEnv: 'AZURE_OPENAI_API_KEY',
    apiKeyHeader: 'api-key',
  },
  'azure-openai-responses': {
    apiKeyEnv: 'AZURE_OPENAI_API_KEY',
    apiKeyHeader: 'api-key',
  },
};

function providerPresetIds(): string[] {
  return Object.keys(PROVIDER_PRESETS).sort();
}

/**
 * Merge a named preset under the model's explicit fields. `llm` supplies
 * global defaults for retry, timeout, and prompt caching when present.
 */
export function resolveModel(model: LlmModelConfig, llm?: LlmConfig): LlmModelConfig {
  const preset = model.preset ? PROVIDER_PRESETS[model.preset] : undefined;
  if (model.preset && !preset) {
    throw new Error(
      `opsh: unknown model preset "${model.preset}". Use one of: ${providerPresetIds().join(', ')}.`,
    );
  }
  const merged: LlmModelConfig = {
    ...(preset ?? {}),
    ...model,
  };
  const headers = { ...(preset?.headers ?? {}), ...(model.headers ?? {}) };
  return {
    ...merged,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(merged.requestTimeoutMs === undefined && llm?.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: llm.requestTimeoutMs }
      : {}),
    ...(merged.streamIdleTimeoutMs === undefined && llm?.streamIdleTimeoutMs !== undefined
      ? { streamIdleTimeoutMs: llm.streamIdleTimeoutMs }
      : {}),
    ...(merged.maxRetries === undefined && llm?.maxRetries !== undefined
      ? { maxRetries: llm.maxRetries }
      : {}),
    ...(merged.retryBaseDelayMs === undefined && llm?.retryBaseDelayMs !== undefined
      ? { retryBaseDelayMs: llm.retryBaseDelayMs }
      : {}),
    ...(merged.retryMaxDelayMs === undefined && llm?.retryMaxDelayMs !== undefined
      ? { retryMaxDelayMs: llm.retryMaxDelayMs }
      : {}),
    ...(merged.retryMaxElapsedMs === undefined && llm?.retryMaxElapsedMs !== undefined
      ? { retryMaxElapsedMs: llm.retryMaxElapsedMs }
      : {}),
    ...(merged.promptCaching === undefined && llm?.promptCaching !== undefined
      ? { promptCaching: llm.promptCaching }
      : {}),
  };
}
