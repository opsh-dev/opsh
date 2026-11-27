import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmModelConfig } from '../../../src/llm/config.js';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import { discoverContextWindow } from '../../../src/llm/contextWindow.js';

function model(patch: Partial<LlmModelConfig> = {}): LlmModelConfig {
  return {
    id: 'deepseek-vllm',
    provider: 'openai-compatible',
    model: 'Deepseek41Flash',
    baseURL: `http://vllm-${Math.random().toString(36).slice(2)}/v1`,
    inputCostPerMTok: 0,
    outputCostPerMTok: 0,
    ...patch,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('context window discovery', () => {
  it('reads max_model_len from an OpenAI-compatible model inventory', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'Deepseek41Flash', owned_by: 'vllm', max_model_len: 1_048_576 }],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const configured = model();

    await expect(discoverContextWindow(configured, DEFAULT_CONFIG.llm)).resolves.toBe(1_048_576);
    expect(fetchMock).toHaveBeenCalledWith(
      `${configured.baseURL}/models`,
      expect.objectContaining({ headers: expect.any(Object) }),
    );
  });

  it('supports the one-model fallback and alternate limit fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ data: [{ id: 'local-model', context_length: 32_768 }] }),
          { status: 200 },
        ),
      ),
    );

    await expect(discoverContextWindow(model(), DEFAULT_CONFIG.llm)).resolves.toBe(32_768);
  });

  it('leaves the window unknown when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('unauthorized', { status: 401 })),
    );

    await expect(discoverContextWindow(model(), DEFAULT_CONFIG.llm)).resolves.toBeUndefined();
  });

  it('does not query when the model already has a context window', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      discoverContextWindow(model({ contextWindow: 64_000 }), DEFAULT_CONFIG.llm),
    ).resolves.toBe(64_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores non-OpenAI-compatible models', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      discoverContextWindow(model({ provider: 'anthropic' }), DEFAULT_CONFIG.llm),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
