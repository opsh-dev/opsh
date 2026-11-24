import { describe, expect, it } from 'vitest';
import type { CatalogProvider } from '../../../../src/llm/catalogData.js';
import {
  buildModelChoices,
  CUSTOM_MODEL_SECTION,
  providerHasUsableKey,
} from '../../../../src/ui/models/modelChoices.js';

function provider(
  id: string,
  name: string,
  apiKeyEnv: string | undefined,
  models: string[],
): CatalogProvider {
  return {
    id,
    name,
    description: `${name} models`,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    models: models.map((model) => ({
      id: `${id}/${model}`,
      label: model,
      provider: 'openai-compatible',
      model,
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
    })),
  };
}

describe('model choices', () => {
  it('lists configured models first, then connected providers by name', () => {
    const choices = buildModelChoices(
      [{ id: 'custom', label: 'Custom model', provider: 'openai-compatible', model: 'custom' }],
      [
        provider('zeta', 'Zeta', 'ZETA_KEY', ['z1']),
        provider('alpha', 'Alpha', 'ALPHA_KEY', ['a1']),
        provider('hidden', 'Hidden', 'HIDDEN_KEY', ['h1']),
      ],
      undefined,
      (item) => item.id !== 'hidden',
    );
    expect(choices.map((choice) => [choice.section, choice.id])).toEqual([
      [CUSTOM_MODEL_SECTION, 'custom'],
      ['Alpha', 'alpha/a1'],
      ['Zeta', 'zeta/z1'],
    ]);
    expect(choices[1]?.provider).toBe('alpha');
  });

  it('keeps the active model visible when its provider is no longer connected', () => {
    const choices = buildModelChoices(
      [],
      [provider('alpha', 'Alpha', 'ALPHA_KEY', ['a1'])],
      'alpha/a1',
      () => false,
    );
    expect(choices.map((choice) => choice.id)).toEqual(['alpha/a1']);
  });

  it('prefers a configured model when ids collide with the catalog', () => {
    const choices = buildModelChoices(
      [{ id: 'alpha/a1', label: 'Private a1', provider: 'openai-compatible', model: 'private' }],
      [provider('alpha', 'Alpha', 'ALPHA_KEY', ['a1'])],
      undefined,
      () => true,
    );
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({
      id: 'alpha/a1',
      label: 'Private a1',
      section: CUSTOM_MODEL_SECTION,
    });
  });

  it('supports providers that need no key', () => {
    const choices = buildModelChoices(
      [],
      [provider('local', 'Local', undefined, ['local-model'])],
      undefined,
      (item) => !item.apiKeyEnv,
    );
    expect(choices.map((choice) => choice.id)).toEqual(['local/local-model']);
  });

  it('treats only key-backed providers with a present key as connected', () => {
    const previous = process.env.OPSH_TEST_PROVIDER_KEY;
    delete process.env.OPSH_TEST_PROVIDER_KEY;
    try {
      expect(
        providerHasUsableKey(provider('alpha', 'Alpha', 'OPSH_TEST_PROVIDER_KEY', ['a1'])),
      ).toBe(false);
      expect(providerHasUsableKey(provider('local', 'Local', undefined, ['l1']))).toBe(false);
      process.env.OPSH_TEST_PROVIDER_KEY = 'test-key';
      expect(
        providerHasUsableKey(provider('alpha', 'Alpha', 'OPSH_TEST_PROVIDER_KEY', ['a1'])),
      ).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.OPSH_TEST_PROVIDER_KEY;
      else process.env.OPSH_TEST_PROVIDER_KEY = previous;
    }
  });
});
