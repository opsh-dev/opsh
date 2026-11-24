import { describe, expect, it } from 'vitest';
import { MODEL_CATALOG } from '../../../src/llm/catalogData.js';
import {
  allCatalogModels,
  catalogProviderForModel,
  findCatalogModel,
  findCatalogProvider,
} from '../../../src/llm/catalog.js';
import { resolveModel } from '../../../src/llm/presets.js';

describe('provider catalog', () => {
  it('has unique provider and model ids', () => {
    const providerIds = MODEL_CATALOG.map((provider) => provider.id);
    expect(new Set(providerIds).size).toBe(providerIds.length);

    const modelIds = allCatalogModels().map((model) => model.id);
    expect(new Set(modelIds).size).toBe(modelIds.length);
  });

  it('keeps provider keys consistent with their models', () => {
    for (const provider of MODEL_CATALOG) {
      expect(provider.models.length).toBeGreaterThan(0);
      for (const model of provider.models) {
        expect(model.apiKeyEnv).toBe(provider.apiKeyEnv);
        expect(model.label).toBeTruthy();
      }
    }
  });

  it('fills a usable endpoint and key environment for every preset model', () => {
    for (const model of allCatalogModels()) {
      const resolved = resolveModel(model);
      expect(resolved.apiKeyEnv).toBeTruthy();
      if (resolved.provider === 'openai-compatible' || resolved.provider === 'openai-responses') {
        expect(resolved.baseURL).toBeTruthy();
      }
      expect(catalogProviderForModel(model.id)).toBeDefined();
      expect(findCatalogModel(model.id)?.id).toBe(model.id);
    }
  });

  it('looks up providers by id', () => {
    const anthropic = findCatalogProvider('anthropic');
    expect(anthropic?.name).toBe('Anthropic');
    expect(findCatalogProvider('missing')).toBeUndefined();
  });
});
