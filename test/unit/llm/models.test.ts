import { describe, expect, it } from 'vitest';
import {
  availableModels,
  findAnyModel,
  findModel,
  modelApiKeyEnv,
  modelDisplay,
  modelKeySource,
  pickInitialModel,
} from '../../../src/llm/registry.js';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { LlmConfig } from '../../../src/llm/config.js';
import { resetCredentialCacheForTests } from '../../../src/llm/credentials.js';

function llm(patch: Partial<LlmConfig> = {}): LlmConfig {
  return { ...DEFAULT_CONFIG.llm, ...patch };
}

describe('model registry', () => {
  it('supports multiple configured models and active selection', () => {
    const config = llm({
      models: [
        { id: 'claude', provider: 'anthropic', model: 'claude-x', apiKeyEnv: 'CLAUDE_KEY' },
        { id: 'local', provider: 'openai-compatible', model: 'qwen', baseURL: 'http://127.0.0.1:11434/v1' },
      ],
      active: 'local',
    });
    expect(availableModels(config).map((model) => model.id)).toEqual(['claude', 'local']);
    expect(findModel(config, 'claude')?.model).toBe('claude-x');
    expect(pickInitialModel(config)?.id).toBe('local');
    expect(pickInitialModel(config, 'claude')?.id).toBe('claude');
    expect(pickInitialModel(config, 'missing')?.id).toBe('local');
    expect(modelApiKeyEnv(findModel(config, 'claude'))).toBe('CLAUDE_KEY');
    expect(modelApiKeyEnv(findModel(config, 'local'))).toBeUndefined();
  });

  it('falls back to legacy single-model config', () => {
    const config = llm({ models: [], model: 'legacy-model', provider: 'anthropic', apiKeyEnv: 'LEGACY_KEY' });
    expect(availableModels(config)).toEqual([
      { id: 'default', label: 'default', provider: 'anthropic', model: 'legacy-model', apiKeyEnv: 'LEGACY_KEY' },
    ]);
    expect(pickInitialModel(config)?.id).toBe('default');
    expect(modelDisplay(pickInitialModel(config))).toContain('legacy-model');
  });

  it('returns no models for an empty configuration', () => {
    const config = llm({ models: [], model: '' });
    expect(availableModels(config)).toEqual([]);
    expect(pickInitialModel(config)).toBeUndefined();
    expect(modelDisplay(undefined)).toBe('(no model configured)');
  });

  it('falls back to standard key environment names for known providers', () => {
    expect(modelApiKeyEnv({ id: 'a', provider: 'anthropic', model: 'x' })).toBe('ANTHROPIC_API_KEY');
    expect(modelApiKeyEnv({ id: 'o', provider: 'openai', model: 'x' })).toBe('OPENAI_API_KEY');
    expect(modelApiKeyEnv({ id: 'c', provider: 'openai-compatible', model: 'x', baseURL: 'http://localhost:1/v1' })).toBeUndefined();
  });

  it('resolves catalog models for persisted preset selections', () => {
    resetCredentialCacheForTests();
    const config = llm({ models: [], model: '' });
    const preset = findAnyModel(config, 'claude-sonnet-4-6');
    expect(preset?.provider).toBe('anthropic');
    expect(pickInitialModel(config, 'claude-sonnet-4-6')?.id).toBe('claude-sonnet-4-6');
    expect(pickInitialModel(config)?.id).toBeUndefined();
  });

  it('prefers a configured model over a catalog id with the same id', () => {
    const config = llm({
      models: [
        { id: 'claude-sonnet-4-6', provider: 'anthropic', model: 'private-claude', apiKeyEnv: 'CLAUDE_KEY' },
      ],
      model: '',
    });
    expect(findAnyModel(config, 'claude-sonnet-4-6')?.model).toBe('private-claude');
  });

  it('reports whether a model key is missing, in the environment, or stored', () => {
    resetCredentialCacheForTests();
    const model = findAnyModel(llm({ models: [], model: '' }), 'claude-sonnet-4-6');
    expect(modelKeySource(model)).toBe(process.env.ANTHROPIC_API_KEY ? 'env' : 'missing');
    expect(modelKeySource(findModel(llm({ models: [], model: '' }), 'none'))).toBe('none');
  });

  it('accepts GOOGLE_API_KEY for Gemini models', () => {
    const previousGemini = process.env.GEMINI_API_KEY;
    const previousGoogle = process.env.GOOGLE_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.GOOGLE_API_KEY = 'test-google-key';
    resetCredentialCacheForTests();
    try {
      const model = findAnyModel(llm({ models: [], model: '' }), 'gemini-3-1-pro');
      expect(modelKeySource(model)).toBe('env');
    } finally {
      if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = previousGemini;
      if (previousGoogle === undefined) delete process.env.GOOGLE_API_KEY;
      else process.env.GOOGLE_API_KEY = previousGoogle;
      resetCredentialCacheForTests();
    }
  });
});
