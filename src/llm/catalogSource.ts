import fs from 'node:fs/promises';
import path from 'node:path';
import type { LlmModelConfig, LlmProviderKind } from './config.js';
import { modelCatalogPath } from '../util/paths.js';
import { MODEL_CATALOG, type CatalogProvider } from './catalogData.js';
import { getModelCatalog, setModelCatalog } from './catalog.js';
import { PROVIDER_PRESETS } from './presets.js';

const CATALOG_URL = 'https://models.dev/api.json';
const CACHE_VERSION = 1;
const TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const FIRST_FETCH_TIMEOUT_MS = 5_000;
const USER_AGENT = 'opsh-model-catalog/1';

export type CatalogSource = 'network' | 'cache' | 'fallback' | 'empty';

export interface CatalogLoadResult {
  source: CatalogSource;
  updatedAt?: number;
  error?: string;
}

const LOCAL_PROVIDERS = new Set(['lmstudio', 'ollama', 'vllm']);
const PRESET_ALIASES: Record<string, string> = {
  togetherai: 'together',
  'together-ai': 'together',
};
const LEGACY_PROVIDER_IDS: Record<string, string> = {
  google: 'gemini',
};
const OPENAI_COMPATIBLE_NPM = new Set([
  '@ai-sdk/openai-compatible',
  '@openrouter/ai-sdk-provider',
  '@ai-sdk/xai',
  '@ai-sdk/groq',
  '@ai-sdk/mistral',
  '@ai-sdk/cerebras',
  '@ai-sdk/togetherai',
  '@ai-sdk/deepinfra',
  '@ai-sdk/perplexity',
  '@ai-sdk/fireworks',
]);
const COMPATIBLE_PROVIDER_IDS = new Set([
  'openrouter',
  'deepseek',
  'xai',
  'groq',
  'mistral',
  'cerebras',
  'togetherai',
  'together',
  'deepinfra',
  'perplexity',
  'fireworks',
  'lmstudio',
  'ollama',
  'vllm',
  'openai-compatible',
]);
const PROVIDER_KINDS = new Set<LlmProviderKind>([
  'anthropic',
  'openai',
  'openai-compatible',
  'openai-responses',
  'gemini',
]);

interface CatalogCache {
  version: number;
  updatedAt: number;
  etag?: string;
  providers: CatalogProvider[];
}

type JsonRecord = Record<string, unknown>;

let loaded = false;
let lastUpdated = 0;
let etag: string | undefined;
let refreshPromise: Promise<boolean> | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let catalogOrigin: CatalogSource = 'fallback';
let catalogError: string | undefined;

function catalogStatus(): CatalogLoadResult {
  return {
    source: catalogOrigin,
    ...(lastUpdated > 0 ? { updatedAt: lastUpdated } : {}),
    ...(catalogError ? { error: catalogError } : {}),
  };
}

/** Current catalog provenance, for startup warnings and diagnostics. */
export function getModelCatalogStatus(): CatalogLoadResult {
  return catalogStatus();
}

function asRecord(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function presetFor(providerId: string) {
  return PROVIDER_PRESETS[PRESET_ALIASES[providerId] ?? providerId];
}

/** Map a models.dev provider to the provider adapters opsh can actually speak. */
function providerKind(providerId: string, npm: string | undefined): LlmProviderKind | undefined {
  if (providerId === 'anthropic' || npm === '@ai-sdk/anthropic') return 'anthropic';
  if (providerId === 'openai' || npm === '@ai-sdk/openai') return 'openai';
  if (providerId === 'google' || npm === '@ai-sdk/google') return 'gemini';
  if (npm && OPENAI_COMPATIBLE_NPM.has(npm)) return 'openai-compatible';
  if (COMPATIBLE_PROVIDER_IDS.has(providerId)) return 'openai-compatible';
  return undefined;
}

function keyEnvFor(providerId: string, env: readonly string[]): string | undefined {
  if (LOCAL_PROVIDERS.has(providerId)) return undefined;
  if (providerId === 'google' && env.includes('GEMINI_API_KEY')) return 'GEMINI_API_KEY';
  return env[0] ?? presetFor(providerId)?.apiKeyEnv;
}

/**
 * models.dev publishes base URLs in AI SDK form, where Anthropic-compatible
 * providers include the `/v1` version segment. The Anthropic SDK appends
 * `/v1/messages` itself, so drop the segment to avoid `/v1/v1/messages`.
 */
function anthropicBaseURLFor(api: string): string {
  return api.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function baseURLFor(
  providerId: string,
  providerApi: string | undefined,
  kind: LlmProviderKind,
): string | undefined {
  const base = providerApi ?? presetFor(providerId)?.baseURL;
  if (base) return kind === 'anthropic' ? anthropicBaseURLFor(base) : base;
  if (kind === 'openai-responses') return 'https://api.openai.com/v1';
  return undefined;
}

function legacyIdFor(providerId: string, modelId: string): string | undefined {
  const legacyProviderId = LEGACY_PROVIDER_IDS[providerId] ?? providerId;
  const legacyProvider = MODEL_CATALOG.find((provider) => provider.id === legacyProviderId);
  return legacyProvider?.models.find((model) => model.model === modelId)?.id;
}

function modelIdFor(
  providerId: string,
  servedId: string,
  usedIds: Set<string>,
): string {
  const legacy = legacyIdFor(providerId, servedId);
  if (legacy && !usedIds.has(legacy)) {
    usedIds.add(legacy);
    return legacy;
  }
  let id = `${providerId}/${servedId}`;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${providerId}/${servedId}-${suffix}`;
    suffix++;
  }
  usedIds.add(id);
  return id;
}

function normalizeModel(
  provider: JsonRecord,
  providerId: string,
  providerKindValue: LlmProviderKind,
  model: JsonRecord,
  usedIds: Set<string>,
): LlmModelConfig | undefined {
  const servedId = asString(model.id);
  if (!servedId) return undefined;
  const type = asString(model.type) ?? 'chat';
  if (type !== 'chat') return undefined;
  if (asString(model.status) === 'deprecated') return undefined;
  const modalities = asRecord(model.modalities);
  const outputs = asStringArray(modalities?.output);
  if (outputs.length > 0 && !outputs.includes('text')) return undefined;
  const inputs = asStringArray(modalities?.input);

  const kind: LlmProviderKind =
    providerKindValue === 'openai' && (asBoolean(model.reasoning) || /^(?:gpt-5|gpt-6|o[3-9])/.test(servedId))
      ? 'openai-responses'
      : providerKindValue;

  const env = asStringArray(provider.env);
  const apiKeyEnv = keyEnvFor(providerId, env);
  const presetId = PRESET_ALIASES[providerId] ?? providerId;
  const preset = PROVIDER_PRESETS[presetId];
  const apiKeyHeader = preset?.apiKeyHeader;
  const baseURL = baseURLFor(providerId, asString(provider.api), kind);
  if (kind === 'openai-compatible' && !baseURL) return undefined;

  const limit = asRecord(model.limit);
  const contextWindow = asNumber(limit?.context);
  const maxOutputTokens = asNumber(limit?.output);
  const cost = asRecord(model.cost);
  const inputCostPerMTok = asNumber(cost?.input);
  const outputCostPerMTok = asNumber(cost?.output);
  const cacheReadCostPerMTok = asNumber(cost?.cache_read);
  const cacheWriteCostPerMTok = asNumber(cost?.cache_write);
  const reasoning = asBoolean(model.reasoning) === true;
  const needsCompletionTokens = reasoning || /^(?:gpt-5|gpt-6|o[3-9])/.test(servedId);
  const local = LOCAL_PROVIDERS.has(providerId);
  const supportsTools = asBoolean(model.tool_call) !== false;
  const supportsVision = asBoolean(model.attachment) === true || inputs.some((item) => item.startsWith('image/'));

  return {
    id: modelIdFor(providerId, servedId, usedIds),
    label: asString(model.name) ?? servedId,
    provider: kind,
    model: servedId,
    ...(preset ? { preset: presetId } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(apiKeyHeader ? { apiKeyHeader } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(local ? { streamUsage: false } : {}),
    ...(kind === 'openai' && needsCompletionTokens
      ? { maxTokensField: 'max_completion_tokens' as const }
      : {}),
    ...(asBoolean(model.temperature) === false || reasoning ? { temperature: null } : {}),
    ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
    ...(maxOutputTokens && maxOutputTokens > 0 ? { maxOutputTokens } : {}),
    supportsTools,
    ...(supportsVision ? { supportsVision: true } : {}),
    ...(reasoning ? { supportsThinking: true } : {}),
    ...(inputCostPerMTok !== undefined ? { inputCostPerMTok } : {}),
    ...(outputCostPerMTok !== undefined ? { outputCostPerMTok } : {}),
    ...(cacheReadCostPerMTok !== undefined ? { cacheReadCostPerMTok } : {}),
    ...(cacheWriteCostPerMTok !== undefined ? { cacheWriteCostPerMTok } : {}),
  };
}

/**
 * Decode models.dev's public catalog into opsh provider entries. Providers
 * whose API cannot be reached through one of opsh's adapters are skipped, as
 * are non-chat, non-text, and deprecated models.
 */
export function normalizeModelsDevCatalog(raw: unknown): CatalogProvider[] {
  const root = asRecord(raw);
  if (!root) return [];
  const usedIds = new Set<string>();
  const seenProviders = new Set<string>();
  const providers: CatalogProvider[] = [];
  for (const value of Object.values(root)) {
    const provider = asRecord(value);
    if (!provider) continue;
    const providerId = asString(provider.id);
    const providerName = asString(provider.name);
    if (!providerId || !providerName || seenProviders.has(providerId)) continue;
    const kind = providerKind(providerId, asString(provider.npm));
    if (!kind) continue;
    const modelsRecord = asRecord(provider.models);
    if (!modelsRecord) continue;
    const models: LlmModelConfig[] = [];
    for (const modelValue of Object.values(modelsRecord)) {
      const model = asRecord(modelValue);
      if (!model) continue;
      const normalized = normalizeModel(provider, providerId, kind, model, usedIds);
      if (normalized) models.push(normalized);
    }
    if (models.length === 0) continue;
    seenProviders.add(providerId);
    models.sort((a, b) => (a.label ?? a.id).localeCompare(b.label ?? b.id));
    const apiKeyEnv = keyEnvFor(providerId, asStringArray(provider.env));
    const apiKeyHeader = presetFor(providerId)?.apiKeyHeader;
    providers.push({
      id: providerId,
      name: providerName,
      description: `${models.length} model${models.length === 1 ? '' : 's'}`,
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(apiKeyHeader ? { apiKeyHeader } : {}),
      models,
    });
  }
  return providers.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function isCatalogProvider(value: unknown): value is CatalogProvider {
  const provider = asRecord(value);
  if (!provider) return false;
  if (!asString(provider.id) || !asString(provider.name)) return false;
  if (!Array.isArray(provider.models) || provider.models.length === 0) return false;
  return provider.models.every((item) => {
    const model = asRecord(item);
    return (
      Boolean(model) &&
      Boolean(asString(model!.id)) &&
      Boolean(asString(model!.model)) &&
      typeof model!.provider === 'string' &&
      PROVIDER_KINDS.has(model!.provider as LlmProviderKind)
    );
  });
}

function parseCache(raw: unknown): CatalogCache | undefined {
  const cache = asRecord(raw);
  if (!cache) return undefined;
  const updatedAt = asNumber(cache.updatedAt);
  const providers = cache.providers;
  if ((asNumber(cache.version) ?? 0) !== CACHE_VERSION) return undefined;
  if (updatedAt === undefined || !Array.isArray(providers) || !providers.every(isCatalogProvider)) {
    return undefined;
  }
  return {
    version: asNumber(cache.version) ?? CACHE_VERSION,
    updatedAt,
    ...(asString(cache.etag) ? { etag: asString(cache.etag) } : {}),
    providers,
  };
}

async function readCache(): Promise<CatalogCache | undefined> {
  try {
    return parseCache(JSON.parse(await fs.readFile(modelCatalogPath(), 'utf8')) as unknown);
  } catch {
    return undefined;
  }
}

async function writeCache(providers: CatalogProvider[]): Promise<void> {
  const file = modelCatalogPath();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const body = `${JSON.stringify({
    version: CACHE_VERSION,
    updatedAt: lastUpdated,
    ...(etag ? { etag } : {}),
    providers,
  })}\n`;
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, body, { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function fetchCatalog(timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': USER_AGENT,
    };
    if (etag) headers['if-none-match'] = etag;
    const response = await fetch(CATALOG_URL, { headers, signal: controller.signal });
    if (response.status === 304) {
      lastUpdated = Date.now();
      catalogOrigin = 'cache';
      catalogError = undefined;
      await writeCache([...getModelCatalog()]).catch(() => {});
      return true;
    }
    if (!response.ok) {
      catalogError = `models.dev returned HTTP ${response.status}.`;
      return false;
    }
    const raw = (await response.json()) as unknown;
    const providers = normalizeModelsDevCatalog(raw);
    if (providers.length === 0) {
      catalogError = 'models.dev returned no usable chat models.';
      return false;
    }
    setModelCatalog(providers);
    lastUpdated = Date.now();
    catalogOrigin = 'network';
    catalogError = undefined;
    etag = response.headers.get('etag') ?? undefined;
    await writeCache(providers).catch(() => {});
    return true;
  } catch (error) {
    catalogError =
      error instanceof Error && error.name === 'AbortError'
        ? 'The models.dev request timed out.'
        : 'The models.dev request failed.';
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch a fresh catalog. Concurrent callers share one request. */
export function refreshModelCatalog(force = false, timeoutMs = FETCH_TIMEOUT_MS): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  if (!force && lastUpdated > 0 && Date.now() - lastUpdated < TTL_MS) {
    return Promise.resolve(true);
  }
  refreshPromise = fetchCatalog(timeoutMs).finally(() => {
    refreshPromise = undefined;
  });
  return refreshPromise;
}

/** Refresh in the background when the cached catalog has aged out. */
export function refreshModelCatalogIfStale(): void {
  if (refreshPromise) return;
  if (lastUpdated > 0 && Date.now() - lastUpdated < TTL_MS) return;
  void refreshModelCatalog();
}

/**
 * Load the cached catalog, then refresh in the background. On a first run with
 * no cache, wait briefly for the network so `/models` opens with the live list;
 * on failure the curated bundled catalog stays active.
 */
export async function loadModelCatalog(): Promise<CatalogLoadResult> {
  if (loaded) return catalogStatus();
  loaded = true;
  if (!refreshTimer) {
    refreshTimer = setInterval(() => refreshModelCatalogIfStale(), TTL_MS);
    refreshTimer.unref?.();
  }
  const cache = await readCache();
  if (cache) {
    setModelCatalog(cache.providers);
    lastUpdated = cache.updatedAt;
    etag = cache.etag;
    catalogOrigin = 'cache';
    catalogError = undefined;
    refreshModelCatalogIfStale();
    return catalogStatus();
  }
  const fetched = await refreshModelCatalog(true, FIRST_FETCH_TIMEOUT_MS);
  if (!fetched) {
    catalogOrigin = getModelCatalog().length > 0 ? 'fallback' : 'empty';
  }
  return catalogStatus();
}

/** Test-only reset so suites do not share fetched or cached catalog state. */
export function resetModelCatalogSourceForTests(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = undefined;
  }
  loaded = false;
  lastUpdated = 0;
  etag = undefined;
  refreshPromise = undefined;
  catalogOrigin = 'fallback';
  catalogError = undefined;
}

export { CATALOG_URL, TTL_MS };
