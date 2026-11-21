import type { LlmConfig, LlmModelConfig } from '../config/types.js';
import type { LLMProvider } from './types.js';
import { AnthropicProvider } from './anthropic.js';
import { GeminiProvider } from './gemini.js';
import { OpenAICompatibleProvider } from './openai.js';
import { OpenAIResponsesProvider } from './openaiResponses.js';
import { resolveModel } from './presets.js';
import { findCatalogModel } from './catalog.js';
import { credentialSource, type CredentialSource } from './credentials.js';

/**
 * Return configured models. If llm.models is empty, the legacy single-model
 * fields (llm.provider/model/apiKeyEnv/baseURL) are treated as a model called
 * "default" for backward compatibility.
 */
export function availableModels(llm: LlmConfig): LlmModelConfig[] {
  if (llm.models.length > 0) return llm.models;
  if (!llm.model) return [];
  return [
    {
      id: 'default',
      label: 'default',
      provider: llm.provider,
      model: llm.model,
      ...(llm.apiKeyEnv ? { apiKeyEnv: llm.apiKeyEnv } : {}),
      ...(llm.baseURL ? { baseURL: llm.baseURL } : {}),
    },
  ];
}

export function findModel(llm: LlmConfig, id: string | undefined): LlmModelConfig | undefined {
  if (!id) return undefined;
  return availableModels(llm).find((model) => model.id === id);
}

/** Configured models take precedence over catalog preset models. */
export function findAnyModel(llm: LlmConfig, id: string | undefined): LlmModelConfig | undefined {
  return findModel(llm, id) ?? (id ? findCatalogModel(id) : undefined);
}

export function pickInitialModel(llm: LlmConfig, persistedId?: string): LlmModelConfig | undefined {
  const models = availableModels(llm);
  return (
    findAnyModel(llm, persistedId) ??
    findAnyModel(llm, llm.active) ??
    models[0]
  );
}

export function modelDisplay(model: LlmModelConfig | undefined): string {
  if (!model) return '(no model configured)';
  return `${model.label ?? model.id} · ${model.provider}/${model.model}`;
}

export function modelApiKeyEnv(model: LlmModelConfig | undefined): string | undefined {
  if (!model) return undefined;
  const resolved = resolveModel(model);
  if (resolved.apiKeyEnv) return resolved.apiKeyEnv;
  if (resolved.provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  if (resolved.provider === 'openai' || resolved.provider === 'openai-responses') return 'OPENAI_API_KEY';
  if (resolved.provider === 'gemini') return 'GEMINI_API_KEY';
  return undefined;
}

export type ModelKeySource = CredentialSource | 'missing' | 'none';

/** Where a model's key comes from, for the /models picker and startup checks. */
export function modelKeySource(model: LlmModelConfig | undefined): ModelKeySource {
  const env = modelApiKeyEnv(model);
  if (!env) return 'none';
  const primary = credentialSource(env);
  if (primary) return primary;
  // Gemini accepts either variable; the provider already falls back this way.
  if (env === 'GEMINI_API_KEY') return credentialSource('GOOGLE_API_KEY') ?? 'missing';
  return 'missing';
}

export interface ModelPricing {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok: number;
  cacheWritePerMTok: number;
}

export function modelPricing(model: LlmModelConfig | undefined, llm: LlmConfig): ModelPricing {
  const resolved = model ? resolveModel(model, llm) : undefined;
  const inputPerMTok = resolved?.inputCostPerMTok ?? llm.inputCostPerMTok;
  return {
    inputPerMTok,
    outputPerMTok: resolved?.outputCostPerMTok ?? llm.outputCostPerMTok,
    cacheReadPerMTok: resolved?.cacheReadCostPerMTok ?? llm.cacheReadCostPerMTok ?? inputPerMTok,
    cacheWritePerMTok: resolved?.cacheWriteCostPerMTok ?? llm.cacheWriteCostPerMTok ?? inputPerMTok,
  };
}

/** Compact capability string for the /models picker. */
export function modelCapabilities(model: LlmModelConfig): string {
  const parts: string[] = [];
  if (model.contextWindow) parts.push(`${Math.round(model.contextWindow / 1000)}k ctx`);
  if (model.supportsTools === false) parts.push('no tools');
  if (model.supportsThinking) parts.push('thinking');
  if (model.supportsVision) parts.push('vision');
  return parts.join(' · ');
}

export function createProvider(model: LlmModelConfig, llm?: LlmConfig): LLMProvider {
  const resolved = resolveModel(model, llm);
  switch (resolved.provider) {
    case 'anthropic':
      return new AnthropicProvider(resolved);
    case 'openai':
    case 'openai-compatible':
      return new OpenAICompatibleProvider(resolved);
    case 'openai-responses':
      return new OpenAIResponsesProvider(resolved);
    case 'gemini':
      return new GeminiProvider(resolved);
    default:
      throw new Error(`opsh: unsupported LLM provider "${String((resolved as { provider?: unknown }).provider)}"`);
  }
}
