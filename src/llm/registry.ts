import type { LlmConfig, LlmModelConfig } from '../config/types.js';
import type { LLMProvider } from './types.js';
import { AnthropicProvider } from './anthropic.js';
import { OpenAICompatibleProvider } from './openai.js';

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

export function pickInitialModel(llm: LlmConfig, persistedId?: string): LlmModelConfig | undefined {
  const models = availableModels(llm);
  return (
    findModel(llm, persistedId) ??
    findModel(llm, llm.active) ??
    models[0]
  );
}

export function modelDisplay(model: LlmModelConfig | undefined): string {
  if (!model) return '(no model configured)';
  return `${model.label ?? model.id} · ${model.provider}/${model.model}`;
}

export function modelApiKeyEnv(model: LlmModelConfig | undefined): string | undefined {
  if (!model) return undefined;
  if (model.apiKeyEnv) return model.apiKeyEnv;
  if (model.provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  if (model.provider === 'openai') return 'OPENAI_API_KEY';
  return undefined;
}

export function modelPricing(
  model: LlmModelConfig | undefined,
  llm: LlmConfig,
): { inputPerMTok: number; outputPerMTok: number } {
  return {
    inputPerMTok: model?.inputCostPerMTok ?? llm.inputCostPerMTok,
    outputPerMTok: model?.outputCostPerMTok ?? llm.outputCostPerMTok,
  };
}

export function createProvider(model: LlmModelConfig): LLMProvider {
  switch (model.provider) {
    case 'anthropic':
      return new AnthropicProvider(model);
    case 'openai':
    case 'openai-compatible':
      return new OpenAICompatibleProvider(model);
    default:
      throw new Error(`opsh: unsupported LLM provider "${String((model as { provider?: unknown }).provider)}"`);
  }
}
