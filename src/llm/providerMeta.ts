import type { LlmProviderKind } from './config.js';

export interface ProviderMeta {
  kind: LlmProviderKind;
  label: string;
  /** Environment variable used when a model does not name one. */
  defaultKeyEnv?: string;
  /** Additional key environment variables accepted as fallback. */
  fallbackKeyEnvs?: readonly string[];
  defaultBaseURL?: string;
  /** models.dev provider ids that use this adapter. */
  catalogIds?: readonly string[];
  /** models.dev npm packages that use this adapter. */
  npmPackages?: readonly string[];
}

export const PROVIDER_META: Readonly<Record<LlmProviderKind, ProviderMeta>> = {
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic',
    defaultKeyEnv: 'ANTHROPIC_API_KEY',
    catalogIds: ['anthropic'],
    npmPackages: ['@ai-sdk/anthropic'],
  },
  openai: {
    kind: 'openai',
    label: 'OpenAI',
    defaultKeyEnv: 'OPENAI_API_KEY',
    defaultBaseURL: 'https://api.openai.com/v1',
    catalogIds: ['openai'],
    npmPackages: ['@ai-sdk/openai'],
  },
  'openai-compatible': {
    kind: 'openai-compatible',
    label: 'OpenAI-compatible',
    catalogIds: [
      'openrouter',
      'deepseek',
      'xai',
      'groq',
      'mistral',
      'cerebras',
      'togetherai',
      'together',
      'deepinfra',
      'perplexity',
      'fireworks',
      'lmstudio',
      'ollama',
      'vllm',
      'openai-compatible',
    ],
    npmPackages: [
      '@ai-sdk/openai-compatible',
      '@openrouter/ai-sdk-provider',
      '@ai-sdk/xai',
      '@ai-sdk/groq',
      '@ai-sdk/mistral',
      '@ai-sdk/cerebras',
      '@ai-sdk/togetherai',
      '@ai-sdk/deepinfra',
      '@ai-sdk/perplexity',
      '@ai-sdk/fireworks',
    ],
  },
  'openai-responses': {
    kind: 'openai-responses',
    label: 'OpenAI Responses',
    defaultKeyEnv: 'OPENAI_API_KEY',
    defaultBaseURL: 'https://api.openai.com/v1',
  },
  gemini: {
    kind: 'gemini',
    label: 'Gemini',
    defaultKeyEnv: 'GEMINI_API_KEY',
    fallbackKeyEnvs: ['GOOGLE_API_KEY'],
    defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta',
    catalogIds: ['google', 'gemini'],
    npmPackages: ['@ai-sdk/google'],
  },
};

export const PROVIDER_META_LIST: readonly ProviderMeta[] = Object.values(PROVIDER_META);

export function providerMeta(kind: LlmProviderKind): ProviderMeta {
  return PROVIDER_META[kind];
}

/** Map a models.dev provider id or npm package to the adapter opsh can speak. */
export function providerKindForCatalog(
  providerId: string,
  npm?: string,
): LlmProviderKind | undefined {
  for (const meta of PROVIDER_META_LIST) {
    if (meta.catalogIds?.includes(providerId)) return meta.kind;
    if (npm && meta.npmPackages?.includes(npm)) return meta.kind;
  }
  return undefined;
}

export const CATALOG_PRESET_ALIASES: Record<string, string> = {
  togetherai: 'together',
  'together-ai': 'together',
};

export const LEGACY_CATALOG_PROVIDER_IDS: Record<string, string> = {
  google: 'gemini',
};

export const KEYLESS_CATALOG_PROVIDERS = new Set(['lmstudio', 'ollama', 'vllm']);

export function catalogPresetId(providerId: string): string {
  return CATALOG_PRESET_ALIASES[providerId] ?? providerId;
}

export function legacyCatalogProviderId(providerId: string): string {
  return LEGACY_CATALOG_PROVIDER_IDS[providerId] ?? providerId;
}
