import type { LlmModelConfig } from './config.js';
import { MODEL_CATALOG, type CatalogProvider } from './catalogData.js';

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
