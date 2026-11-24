import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import { resolveModel } from '../../../src/llm/presets.js';
import { modelApiKeyEnv, modelPricing } from '../../../src/llm/registry.js';

describe('provider presets', () => {
  it('fills base URL and key environment variable', () => {
    const model = resolveModel({
      id: 'deepseek',
      provider: 'openai-compatible',
      model: 'deepseek-chat',
      preset: 'deepseek',
    });
    expect(model.baseURL).toBe('https://api.deepseek.com/v1');
    expect(model.apiKeyEnv).toBe('DEEPSEEK_API_KEY');
    expect(model.supportsThinking).toBe(true);
  });

  it('lets explicit model fields override preset defaults', () => {
    const model = resolveModel({
      id: 'ds',
      provider: 'openai-compatible',
      model: 'deepseek-reasoner',
      preset: 'deepseek',
      baseURL: 'http://127.0.0.1:9000/v1',
      apiKeyEnv: 'LOCAL_KEY',
    });
    expect(model.baseURL).toBe('http://127.0.0.1:9000/v1');
    expect(model.apiKeyEnv).toBe('LOCAL_KEY');
  });

  it('merges preset and model headers', () => {
    const model = resolveModel({
      id: 'or',
      provider: 'openai-compatible',
      model: 'openai/gpt-5',
      preset: 'openrouter',
      headers: { 'X-Custom': 'yes' },
    });
    expect(model.headers).toEqual({ 'X-Title': 'opsh', 'X-Custom': 'yes' });
  });

  it('rejects unknown presets with a useful list', () => {
    expect(() =>
      resolveModel({ id: 'x', provider: 'openai-compatible', model: 'm', preset: 'nope' }),
    ).toThrow(/unknown model preset "nope".*deepseek/s);
  });

  it('reports key variables for presets and new providers', () => {
    expect(
      modelApiKeyEnv({ id: 'g', provider: 'gemini', model: 'gemini-2.5-pro', preset: 'gemini' }),
    ).toBe('GEMINI_API_KEY');
    expect(modelApiKeyEnv({ id: 'r', provider: 'openai-responses', model: 'gpt-5' })).toBe(
      'OPENAI_API_KEY',
    );
  });

  it('fills global retry, timeout, and caching defaults', () => {
    const llm = DEFAULT_CONFIG.llm;
    const model = resolveModel({ id: 'a', provider: 'anthropic', model: 'claude' }, llm);
    expect(model.requestTimeoutMs).toBe(llm.requestTimeoutMs);
    expect(model.maxRetries).toBe(llm.maxRetries);
    expect(model.retryBaseDelayMs).toBe(llm.retryBaseDelayMs);
    expect(model.promptCaching).toBe(llm.promptCaching);
  });

  it('falls back cache pricing to the input rate', () => {
    const llm = { ...DEFAULT_CONFIG.llm, inputCostPerMTok: 3, cacheReadCostPerMTok: 0.3 };
    const pricing = modelPricing(undefined, llm);
    expect(pricing.inputPerMTok).toBe(3);
    expect(pricing.cacheReadPerMTok).toBe(0.3);
    expect(pricing.cacheWritePerMTok).toBe(3);
  });
});
