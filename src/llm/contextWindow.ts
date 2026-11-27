import { credentialFor } from './credentials.js';
import type { LlmConfig, LlmModelConfig } from './config.js';
import { resolveModel } from './presets.js';

const REQUEST_TIMEOUT_MS = 4_000;
const SUCCESS_TTL_MS = 10 * 60_000;
const FAILURE_TTL_MS = 30_000;

interface CacheEntry {
  window?: number;
  at: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<number | undefined>>();

function readContextWindow(item: Record<string, unknown>): number | undefined {
  for (const key of [
    'max_model_len',
    'context_length',
    'max_context_length',
    'max_input_tokens',
    'context_window',
  ]) {
    const value = item[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Math.floor(value);
    }
  }
  return undefined;
}

/**
 * Ask an OpenAI-compatible endpoint for its model inventory and use vLLM's
 * `max_model_len` (or a common equivalent) when the configured model omits a
 * context window. Failures are silent and cached briefly so a down or
 * unauthenticated server does not add a request to every prompt.
 */
export async function discoverContextWindow(
  model: LlmModelConfig,
  llm: LlmConfig,
): Promise<number | undefined> {
  if (model.contextWindow && model.contextWindow > 0) return model.contextWindow;
  if (model.provider !== 'openai-compatible') return undefined;

  const resolved = resolveModel(model, llm);
  const baseURL = resolved.baseURL
    ?.replace(/\/+$/, '')
    .replace(/\/chat\/completions$/, '');
  if (!baseURL) return undefined;

  const key = `${baseURL}|${resolved.model}|${resolved.apiKeyEnv ?? ''}`;
  const cached = cache.get(key);
  const ttl = cached?.window ? SUCCESS_TTL_MS : FAILURE_TTL_MS;
  if (cached && Date.now() - cached.at < ttl) return cached.window;

  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async (): Promise<number | undefined> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    timer.unref?.();
    try {
      const apiKey = resolved.apiKeyEnv ? credentialFor(resolved.apiKeyEnv) : undefined;
      const headers: Record<string, string> = {
        accept: 'application/json',
        ...(resolved.headers ?? {}),
      };
      if (apiKey) {
        if (resolved.apiKeyHeader) headers[resolved.apiKeyHeader] = apiKey;
        else headers.authorization = `Bearer ${apiKey}`;
      }

      const response = await fetch(`${baseURL}/models`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as unknown;
      const data = body && typeof body === 'object' && 'data' in body
        ? (body as { data?: unknown }).data
        : undefined;
      if (!Array.isArray(data)) return undefined;

      const items = data.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string',
      );
      const wanted = new Set([resolved.model, resolved.id].filter(Boolean));
      const match =
        items.find((item) => wanted.has(item.id as string)) ??
        items.find((item) =>
          Array.from(wanted).some(
            (id) => id.toLowerCase() === (item.id as string).toLowerCase(),
          ),
        ) ??
        (items.length === 1 ? items[0] : undefined);
      return match ? readContextWindow(match) : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  })();

  inFlight.set(key, request);
  try {
    const window = await request;
    cache.set(key, { window, at: Date.now() });
    return window;
  } finally {
    inFlight.delete(key);
  }
}
