import type { LlmModelConfig } from '../config/types.js';
import type { CatalogProvider } from '../llm/catalog.js';
import { credentialSource } from '../llm/credentials.js';
import type { ModelChoice } from './commandMenu.js';

/** Section heading for models declared under `llm.models`. */
export const CUSTOM_MODEL_SECTION = 'Custom';

/** A provider is connected once its key is in the environment or auth store. */
export function providerHasUsableKey(provider: CatalogProvider): boolean {
  if (!provider.apiKeyEnv) return false;
  if (credentialSource(provider.apiKeyEnv)) return true;
  // Gemini accepts either variable.
  return provider.apiKeyEnv === 'GEMINI_API_KEY' && Boolean(credentialSource('GOOGLE_API_KEY'));
}

/**
 * Build the flat, grouped `/models` list: configured models first, then the
 * models of every provider that has a usable key. The active model stays
 * visible even if its key was removed, so it can still be replaced knowingly.
 */
export function buildModelChoices(
  configured: readonly LlmModelConfig[],
  providers: readonly CatalogProvider[],
  activeId: string | undefined,
  providerConnected: (provider: CatalogProvider) => boolean,
): ModelChoice[] {
  const choices: ModelChoice[] = [];
  const seen = new Set<string>();
  for (const model of configured) {
    choices.push({
      id: model.id,
      label: model.label ?? model.id,
      section: CUSTOM_MODEL_SECTION,
    });
    seen.add(model.id);
  }
  const ordered = [...providers].sort((a, b) => a.name.localeCompare(b.name));
  for (const provider of ordered) {
    const holdsActive = provider.models.some((model) => model.id === activeId);
    if (!providerConnected(provider) && !holdsActive) continue;
    for (const model of provider.models) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      choices.push({
        id: model.id,
        label: model.label ?? model.id,
        provider: provider.id,
        section: provider.name,
      });
    }
  }
  return choices;
}
