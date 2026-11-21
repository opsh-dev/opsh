import type { LlmModelConfig } from '../config/types.js';

/**
 * Curated provider presets shown by `/models` when no fetched models.dev
 * catalog is available. A catalog entry is a normal model configuration:
 * selecting one activates it, and the API key is stored separately in the
 * credential store. Models added under `llm.models` always win when their id
 * matches a catalog id.
 *
 * At runtime `catalogSource.ts` replaces this list with the fetched catalog.
 * This bundled list is the offline floor, so it only needs to cover common
 * providers and models.
 */
export interface CatalogProvider {
  id: string;
  name: string;
  description: string;
  /** Environment variable and credential-store name for this provider's key. */
  apiKeyEnv?: string;
  /** Send the key in this header instead of `Authorization: Bearer`. */
  apiKeyHeader?: string;
  models: LlmModelConfig[];
}

function model(
  entry: Omit<LlmModelConfig, 'supportsTools'> & { supportsTools?: boolean },
): LlmModelConfig {
  return {
    supportsTools: true,
    ...entry,
  };
}

/** Curated offline fallback used until a models.dev snapshot is available. */
export const MODEL_CATALOG: CatalogProvider[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    description: 'Claude models',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    models: [
      model({
        id: 'claude-opus-4-7',
        label: 'Claude Opus 4.7',
        provider: 'anthropic',
        model: 'claude-opus-4-7',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 5,
        outputCostPerMTok: 25,
        cacheReadCostPerMTok: 0.5,
        cacheWriteCostPerMTok: 6.25,
      }),
      model({
        id: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 3,
        outputCostPerMTok: 15,
        cacheReadCostPerMTok: 0.3,
        cacheWriteCostPerMTok: 3.75,
      }),
      model({
        id: 'claude-haiku-4-5',
        label: 'Claude Haiku 4.5',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        apiKeyEnv: 'ANTHROPIC_API_KEY',
        contextWindow: 200_000,
        maxOutputTokens: 64_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 1,
        outputCostPerMTok: 5,
        cacheReadCostPerMTok: 0.1,
        cacheWriteCostPerMTok: 1.25,
      }),
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'GPT models through the Responses API',
    apiKeyEnv: 'OPENAI_API_KEY',
    models: [
      model({
        id: 'gpt-5-4',
        label: 'GPT-5.4',
        provider: 'openai-responses',
        model: 'gpt-5.4',
        baseURL: 'https://api.openai.com/v1',
        apiKeyEnv: 'OPENAI_API_KEY',
        contextWindow: 1_050_000,
        maxOutputTokens: 128_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 2.5,
        outputCostPerMTok: 15,
        cacheReadCostPerMTok: 0.25,
      }),
      model({
        id: 'gpt-5-4-mini',
        label: 'GPT-5.4 mini',
        provider: 'openai-responses',
        model: 'gpt-5.4-mini',
        baseURL: 'https://api.openai.com/v1',
        apiKeyEnv: 'OPENAI_API_KEY',
        contextWindow: 400_000,
        maxOutputTokens: 128_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 0.75,
        outputCostPerMTok: 4.5,
        cacheReadCostPerMTok: 0.075,
      }),
      model({
        id: 'gpt-5-2-pro',
        label: 'GPT-5.2 Pro',
        provider: 'openai-responses',
        model: 'gpt-5.2-pro',
        baseURL: 'https://api.openai.com/v1',
        apiKeyEnv: 'OPENAI_API_KEY',
        contextWindow: 400_000,
        maxOutputTokens: 128_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 21,
        outputCostPerMTok: 168,
      }),
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    description: 'Gemini models',
    apiKeyEnv: 'GEMINI_API_KEY',
    models: [
      model({
        id: 'gemini-3-1-pro',
        label: 'Gemini 3.1 Pro',
        provider: 'gemini',
        model: 'gemini-3.1-pro-preview',
        apiKeyEnv: 'GEMINI_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 65_536,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 2,
        outputCostPerMTok: 12,
        cacheReadCostPerMTok: 0.2,
      }),
      model({
        id: 'gemini-3-5-flash',
        label: 'Gemini 3.5 Flash',
        provider: 'gemini',
        model: 'gemini-3.5-flash',
        apiKeyEnv: 'GEMINI_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 65_536,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 1.5,
        outputCostPerMTok: 9,
        cacheReadCostPerMTok: 0.15,
      }),
      model({
        id: 'gemini-3-1-flash-lite',
        label: 'Gemini 3.1 Flash Lite',
        provider: 'gemini',
        model: 'gemini-3.1-flash-lite',
        apiKeyEnv: 'GEMINI_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 65_536,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 0.25,
        outputCostPerMTok: 1.5,
        cacheReadCostPerMTok: 0.025,
      }),
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: 'DeepSeek models',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    models: [
      model({
        id: 'deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        provider: 'openai-compatible',
        preset: 'deepseek',
        model: 'deepseek-v4-pro',
        apiKeyEnv: 'DEEPSEEK_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 393_216,
        supportsThinking: true,
        inputCostPerMTok: 0.66,
        outputCostPerMTok: 1.98,
        cacheReadCostPerMTok: 0.022,
      }),
      model({
        id: 'deepseek-v4-flash',
        label: 'DeepSeek V4 Flash',
        provider: 'openai-compatible',
        preset: 'deepseek',
        model: 'deepseek-v4-flash',
        apiKeyEnv: 'DEEPSEEK_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 393_216,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 0.15,
        outputCostPerMTok: 0.6,
        cacheReadCostPerMTok: 0.003,
      }),
    ],
  },
  {
    id: 'xai',
    name: 'xAI',
    description: 'Grok models',
    apiKeyEnv: 'XAI_API_KEY',
    models: [
      model({
        id: 'grok-4-7',
        label: 'Grok 4.7',
        provider: 'openai-compatible',
        preset: 'xai',
        model: 'grok-4.7',
        apiKeyEnv: 'XAI_API_KEY',
        contextWindow: 500_000,
        maxOutputTokens: 500_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 2,
        outputCostPerMTok: 6,
        cacheReadCostPerMTok: 0.5,
      }),
      model({
        id: 'grok-4-3',
        label: 'Grok 4.3',
        provider: 'openai-compatible',
        preset: 'xai',
        model: 'grok-4.3',
        apiKeyEnv: 'XAI_API_KEY',
        contextWindow: 1_000_000,
        maxOutputTokens: 30_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 1.25,
        outputCostPerMTok: 2.5,
        cacheReadCostPerMTok: 0.2,
      }),
    ],
  },
  {
    id: 'groq',
    name: 'Groq',
    description: 'Fast hosted open models',
    apiKeyEnv: 'GROQ_API_KEY',
    models: [
      model({
        id: 'groq-gpt-oss-120b',
        label: 'GPT OSS 120B',
        provider: 'openai-compatible',
        preset: 'groq',
        model: 'openai/gpt-oss-120b',
        apiKeyEnv: 'GROQ_API_KEY',
        contextWindow: 131_072,
        maxOutputTokens: 65_536,
        supportsThinking: true,
        inputCostPerMTok: 0.15,
        outputCostPerMTok: 0.6,
        cacheReadCostPerMTok: 0.075,
      }),
      model({
        id: 'groq-llama-3-3-70b',
        label: 'Llama 3.3 70B',
        provider: 'openai-compatible',
        preset: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKeyEnv: 'GROQ_API_KEY',
        contextWindow: 131_072,
        maxOutputTokens: 32_768,
        inputCostPerMTok: 0.59,
        outputCostPerMTok: 0.79,
      }),
    ],
  },
  {
    id: 'mistral',
    name: 'Mistral',
    description: 'Mistral and Codestral models',
    apiKeyEnv: 'MISTRAL_API_KEY',
    models: [
      model({
        id: 'mistral-large',
        label: 'Mistral Large',
        provider: 'openai-compatible',
        preset: 'mistral',
        model: 'mistral-large-latest',
        apiKeyEnv: 'MISTRAL_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 262_144,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 0.7,
        outputCostPerMTok: 2.1,
        cacheReadCostPerMTok: 0.07,
      }),
      model({
        id: 'mistral-small-4',
        label: 'Mistral Small 4',
        provider: 'openai-compatible',
        preset: 'mistral',
        model: 'mistral-small-2603',
        apiKeyEnv: 'MISTRAL_API_KEY',
        contextWindow: 262_144,
        maxOutputTokens: 256_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 0.15,
        outputCostPerMTok: 0.6,
        cacheReadCostPerMTok: 0.015,
      }),
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    description: 'One key for many model providers',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    models: [
      model({
        id: 'openrouter-gpt-5-4',
        label: 'GPT-5.4',
        provider: 'openai-compatible',
        preset: 'openrouter',
        model: 'openai/gpt-5.4',
        apiKeyEnv: 'OPENROUTER_API_KEY',
        contextWindow: 1_050_000,
        maxOutputTokens: 128_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 2.5,
        outputCostPerMTok: 15,
        cacheReadCostPerMTok: 0.25,
      }),
      model({
        id: 'openrouter-deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        provider: 'openai-compatible',
        preset: 'openrouter',
        model: 'deepseek/deepseek-v4-pro',
        apiKeyEnv: 'OPENROUTER_API_KEY',
        contextWindow: 1_048_576,
        maxOutputTokens: 393_216,
        supportsThinking: true,
        inputCostPerMTok: 0.9,
        outputCostPerMTok: 1.5,
        cacheReadCostPerMTok: 0.2,
      }),
      model({
        id: 'openrouter-grok-4-7',
        label: 'Grok 4.7',
        provider: 'openai-compatible',
        preset: 'openrouter',
        model: 'x-ai/grok-4.7',
        apiKeyEnv: 'OPENROUTER_API_KEY',
        contextWindow: 500_000,
        maxOutputTokens: 500_000,
        supportsVision: true,
        supportsThinking: true,
        inputCostPerMTok: 2,
        outputCostPerMTok: 6,
        cacheReadCostPerMTok: 0.5,
      }),
    ],
  },
];

/**
 * The catalog currently shown by `/models`. It starts as the curated fallback
 * and is replaced by the fetched models.dev catalog when one is available.
 */
let activeCatalog: CatalogProvider[] = MODEL_CATALOG;

export function getModelCatalog(): readonly CatalogProvider[] {
  return activeCatalog;
}

export function setModelCatalog(providers: CatalogProvider[]): void {
  activeCatalog = providers.length > 0 ? providers : MODEL_CATALOG;
}

/** Test-only reset so suites do not share a fetched catalog. */
export function resetModelCatalogForTests(): void {
  activeCatalog = MODEL_CATALOG;
}

/** Every preset model in catalog order. */
export function allCatalogModels(): LlmModelConfig[] {
  return activeCatalog.flatMap((provider) => provider.models);
}

export function findCatalogProvider(id: string): CatalogProvider | undefined {
  return activeCatalog.find((provider) => provider.id === id);
}

export function findCatalogModel(id: string): LlmModelConfig | undefined {
  for (const provider of activeCatalog) {
    const match = provider.models.find((model) => model.id === id);
    if (match) return match;
  }
  // Keep selections made against the bundled catalog working after a dynamic
  // catalog replaces it, even if that model is no longer listed.
  for (const provider of MODEL_CATALOG) {
    const match = provider.models.find((model) => model.id === id);
    if (match) return match;
  }
  return undefined;
}

/** Provider that owns a catalog model id, if any. */
export function catalogProviderForModel(id: string): CatalogProvider | undefined {
  for (const provider of activeCatalog) {
    if (provider.models.some((model) => model.id === id)) return provider;
  }
  return MODEL_CATALOG.find((provider) => provider.models.some((model) => model.id === id));
}
