import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findCatalogModel, getModelCatalog, resetModelCatalogForTests, setModelCatalog } from '../../../src/llm/catalog.js';
import {
  loadModelCatalog,
  normalizeModelsDevCatalog,
  resetModelCatalogSourceForTests,
} from '../../../src/llm/catalogSource.js';
import { modelCatalogPath } from '../../../src/util/paths.js';

const fixture = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    env: ['ANTHROPIC_API_KEY'],
    npm: '@ai-sdk/anthropic',
    models: {
      'claude-test': {
        id: 'claude-test',
        name: 'Claude Test',
        type: 'chat',
        tool_call: true,
        reasoning: true,
        attachment: true,
        limit: { context: 200000, output: 64000 },
        cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
      },
      'claude-old': {
        id: 'claude-old',
        name: 'Claude Old',
        type: 'chat',
        status: 'deprecated',
      },
      'claude-image': {
        id: 'claude-image',
        name: 'Claude Image',
        type: 'image',
      },
    },
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    env: ['OPENAI_API_KEY'],
    npm: '@ai-sdk/openai',
    models: {
      'gpt-5.9': {
        id: 'gpt-5.9',
        name: 'GPT-5.9',
        type: 'chat',
        tool_call: true,
        reasoning: true,
        limit: { context: 1000000, output: 128000 },
      },
      'gpt-4o-mini': {
        id: 'gpt-4o-mini',
        name: 'GPT-4o mini',
        type: 'chat',
        tool_call: true,
        temperature: true,
      },
    },
  },
  google: {
    id: 'google',
    name: 'Google',
    env: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
    npm: '@ai-sdk/google',
    models: {
      'gemini-test': {
        id: 'gemini-test',
        name: 'Gemini Test',
        type: 'chat',
        tool_call: true,
      },
    },
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    env: ['DEEPSEEK_API_KEY'],
    npm: '@ai-sdk/openai-compatible',
    api: 'https://api.deepseek.com',
    models: {
      'deepseek-test': {
        id: 'deepseek-test',
        name: 'DeepSeek Test',
        type: 'chat',
        tool_call: true,
      },
    },
  },
  unknown: {
    id: 'unknown',
    name: 'Unknown',
    env: ['UNKNOWN_KEY'],
    npm: '@example/unknown-sdk',
    models: {
      'unknown-model': { id: 'unknown-model', name: 'Unknown Model', type: 'chat' },
    },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('models.dev catalog normalization', () => {
  it('maps supported providers and skips unsupported or non-chat models', () => {
    const providers = normalizeModelsDevCatalog(fixture);
    expect(providers.map((provider) => provider.id)).toEqual([
      'anthropic',
      'deepseek',
      'google',
      'openai',
    ]);

    const anthropic = providers.find((provider) => provider.id === 'anthropic')!;
    expect(anthropic.apiKeyEnv).toBe('ANTHROPIC_API_KEY');
    expect(anthropic.models.map((model) => model.model)).toEqual(['claude-test']);
    expect(anthropic.models[0]).toMatchObject({
      provider: 'anthropic',
      supportsTools: true,
      supportsThinking: true,
      supportsVision: true,
      contextWindow: 200000,
      maxOutputTokens: 64000,
      inputCostPerMTok: 3,
      outputCostPerMTok: 15,
    });

    const openai = providers.find((provider) => provider.id === 'openai')!;
    const gpt5 = openai.models.find((model) => model.model === 'gpt-5.9')!;
    const gpt4 = openai.models.find((model) => model.model === 'gpt-4o-mini')!;
    expect(gpt5.provider).toBe('openai-responses');
    expect(gpt5.baseURL).toBe('https://api.openai.com/v1');
    expect(gpt5.temperature).toBeNull();
    expect(gpt4.provider).toBe('openai');
    expect(gpt4.baseURL).toBeUndefined();

    const google = providers.find((provider) => provider.id === 'google')!;
    expect(google.apiKeyEnv).toBe('GEMINI_API_KEY');

    const deepseek = providers.find((provider) => provider.id === 'deepseek')!;
    expect(deepseek.models[0]?.provider).toBe('openai-compatible');
    expect(deepseek.models[0]?.baseURL).toBe('https://api.deepseek.com');
  });

  it('drops the version segment from Anthropic-compatible provider APIs', () => {
    const providers = normalizeModelsDevCatalog({
      'minimax-coding-plan': {
        id: 'minimax-coding-plan',
        name: 'MiniMax Token Plan (minimax.io)',
        env: ['MINIMAX_API_KEY'],
        npm: '@ai-sdk/anthropic',
        api: 'https://api.minimax.io/anthropic/v1',
        models: {
          'MiniMax-M2': {
            id: 'MiniMax-M2',
            name: 'MiniMax M2',
            type: 'chat',
            tool_call: true,
          },
        },
      },
    });
    const minimax = providers.find((provider) => provider.id === 'minimax-coding-plan')!;
    expect(minimax.models[0]).toMatchObject({
      provider: 'anthropic',
      baseURL: 'https://api.minimax.io/anthropic',
      apiKeyEnv: 'MINIMAX_API_KEY',
    });
  });

  it('reuses bundled ids for models that already existed', () => {
    const providers = normalizeModelsDevCatalog(fixture);
    const openai = providers.find((provider) => provider.id === 'openai')!;
    const gpt4 = openai.models.find((model) => model.model === 'gpt-4o-mini')!;
    // The bundled catalog has no gpt-4o-mini entry, so a provider-qualified id is used.
    expect(gpt4.id).toBe('openai/gpt-4o-mini');
  });

  it('installs a fetched catalog for lookups', () => {
    resetModelCatalogForTests();
    resetModelCatalogSourceForTests();
    const providers = normalizeModelsDevCatalog(fixture);
    setModelCatalog(providers);
    expect(findCatalogModel('anthropic/claude-test')?.provider).toBe('anthropic');
    // The bundled fallback remains reachable after a dynamic catalog replaces it.
    expect(findCatalogModel('claude-sonnet-4-6')?.provider).toBe('anthropic');
    resetModelCatalogForTests();
    resetModelCatalogSourceForTests();
  });

  it('handles malformed catalogs without throwing', () => {
    expect(normalizeModelsDevCatalog(null)).toEqual([]);
    expect(normalizeModelsDevCatalog([])).toEqual([]);
    expect(normalizeModelsDevCatalog({ broken: { id: 'broken' } })).toEqual([]);
  });

  it('loads a cached catalog without touching the network', async () => {
    const previous = process.env.XDG_DATA_HOME;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-catalog-'));
    process.env.XDG_DATA_HOME = root;
    try {
      resetModelCatalogForTests();
      resetModelCatalogSourceForTests();
      const providers = normalizeModelsDevCatalog(fixture);
      const file = modelCatalogPath();
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        JSON.stringify({ version: 1, updatedAt: Date.now(), providers }),
        'utf8',
      );
      await loadModelCatalog();
      expect(getModelCatalog().map((provider) => provider.id)).toContain('anthropic');
      expect(findCatalogModel('anthropic/claude-test')?.provider).toBe('anthropic');
      expect((await loadModelCatalog()).source).toBe('cache');
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      resetModelCatalogForTests();
      resetModelCatalogSourceForTests();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('reports the bundled fallback when no cache exists and the network fails', async () => {
    const previous = process.env.XDG_DATA_HOME;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-catalog-'));
    process.env.XDG_DATA_HOME = root;
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    try {
      resetModelCatalogForTests();
      resetModelCatalogSourceForTests();
      const result = await loadModelCatalog();
      expect(result.source).toBe('fallback');
      expect(result.error).toMatch(/request failed/);
      expect(getModelCatalog().length).toBeGreaterThan(0);
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      resetModelCatalogForTests();
      resetModelCatalogSourceForTests();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('reports a network source after a successful first fetch', async () => {
    const previous = process.env.XDG_DATA_HOME;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-catalog-'));
    process.env.XDG_DATA_HOME = root;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => fixture,
      })),
    );
    try {
      resetModelCatalogForTests();
      resetModelCatalogSourceForTests();
      const result = await loadModelCatalog();
      expect(result.source).toBe('network');
      expect(result.error).toBeUndefined();
      expect(getModelCatalog().map((provider) => provider.id)).toContain('openai');
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      resetModelCatalogForTests();
      resetModelCatalogSourceForTests();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
