import type { LlmConfig, LlmModelConfig, LlmProviderKind } from './config.js';
import type { LLMProvider } from './types.js';
import { AnthropicProvider } from './anthropic.js';
import { GeminiProvider } from './gemini.js';
import { OpenAICompatibleProvider } from './openai.js';
import { OpenAIResponsesProvider } from './openaiResponses.js';
import { resolveModel } from './presets.js';

type ProviderFactory = (model: LlmModelConfig) => LLMProvider;

const PROVIDER_FACTORIES: Readonly<Record<LlmProviderKind, ProviderFactory>> = {
  anthropic: (model) => new AnthropicProvider(model),
  openai: (model) => new OpenAICompatibleProvider(model),
  'openai-compatible': (model) => new OpenAICompatibleProvider(model),
  'openai-responses': (model) => new OpenAIResponsesProvider(model),
  gemini: (model) => new GeminiProvider(model),
};

export function createProvider(model: LlmModelConfig, llm?: LlmConfig): LLMProvider {
  const resolved = resolveModel(model, llm);
  const factory = PROVIDER_FACTORIES[resolved.provider];
  if (!factory) {
    throw new Error(
      `opsh: unsupported LLM provider "${String((resolved as { provider?: unknown }).provider)}"`,
    );
  }
  return factory(resolved);
}
