export type LLMFailureKind =
  | 'rate_limit'
  | 'quota'
  | 'auth'
  | 'invalid_request'
  | 'context_overflow'
  | 'content_policy'
  | 'server'
  | 'timeout'
  | 'network'
  | 'aborted'
  | 'invalid_output'
  | 'unknown';

export interface LLMErrorOptions {
  provider: string;
  model: string;
  kind: LLMFailureKind;
  phase?: 'request' | 'stream';
  status?: number;
  code?: string;
  retryAfterMs?: number;
  detail?: string;
  retryable?: boolean;
  cause?: unknown;
}

/** One normalized error shape so retry policy, the task loop, and the TUI agree. */
export class LLMError extends Error {
  readonly provider: string;
  readonly model: string;
  readonly kind: LLMFailureKind;
  readonly phase: 'request' | 'stream';
  readonly status?: number;
  readonly code?: string;
  readonly retryAfterMs?: number;
  readonly detail?: string;
  readonly retryable: boolean;
  override readonly cause?: unknown;

  constructor(message: string, options: LLMErrorOptions) {
    super(message);
    this.name = 'LLMError';
    this.provider = options.provider;
    this.model = options.model;
    this.kind = options.kind;
    this.phase = options.phase ?? 'request';
    if (options.status !== undefined) this.status = options.status;
    if (options.code !== undefined) this.code = options.code;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.detail !== undefined) this.detail = options.detail;
    this.retryable = options.retryable ?? isRetryableKind(options.kind);
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export function isRetryableKind(kind: LLMFailureKind): boolean {
  return (
    kind === 'rate_limit' ||
    kind === 'server' ||
    kind === 'timeout' ||
    kind === 'network' ||
    kind === 'invalid_output' ||
    kind === 'unknown'
  );
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

export function numericStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) return Number(value);
  return undefined;
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(trimmed);
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return undefined;
}

/** Parse a Google `RetryInfo.retryDelay` value such as `12s` or `1m30s`. */
export function parseRetryDelay(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const text = value.trim();
  if (!text) return undefined;
  let total = 0;
  let matched = false;
  const pattern = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi;
  for (const match of text.matchAll(pattern)) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) continue;
    matched = true;
    const unit = match[2]!.toLowerCase();
    total += amount * (unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000);
  }
  if (matched) return Math.max(0, Math.round(total));
  const seconds = Number(text);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
}

export function headerValue(
  headers: Headers | Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export function retryAfterFromHeaders(
  headers: Headers | Record<string, string> | undefined,
): number | undefined {
  const millis = headerValue(headers, 'retry-after-ms');
  if (millis) {
    const parsed = Number(millis);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed);
  }
  return parseRetryAfter(headerValue(headers, 'retry-after') ?? null);
}

type RecordValue = Record<string, unknown>;

function parseJsonObject(value: string | undefined): unknown {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function collectCodes(value: unknown, depth = 0, output: string[] = []): string[] {
  if (depth > 5 || value === undefined || value === null) return output;
  if (Array.isArray(value)) {
    for (const item of value) collectCodes(item, depth + 1, output);
    return output;
  }
  if (typeof value !== 'object') return output;
  const record = value as RecordValue;
  for (const key of ['code', 'type', 'error_type', 'status', 'reason']) {
    const entry = record[key];
    if (typeof entry === 'string' || typeof entry === 'number') output.push(String(entry));
  }
  for (const key of ['error', 'response', 'exception', 'innererror', 'details', 'errors']) {
    if (record[key] !== undefined) collectCodes(record[key], depth + 1, output);
  }
  return output;
}

function detailFrom(value: unknown, depth = 0): string | undefined {
  if (depth > 5 || value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const detail = detailFrom(item, depth + 1);
      if (detail) return detail;
    }
    return undefined;
  }
  if (typeof value !== 'object') return undefined;
  const record = value as RecordValue;
  for (const key of ['message', 'detail', 'description']) {
    const entry = record[key];
    if (typeof entry === 'string' && entry.trim()) return entry.trim();
  }
  for (const key of ['error', 'response', 'errors', 'exception']) {
    const detail = detailFrom(record[key], depth + 1);
    if (detail) return detail;
  }
  return undefined;
}

function findRetryDelay(value: unknown, depth = 0): number | undefined {
  if (depth > 6 || value === undefined || value === null) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const delay = findRetryDelay(item, depth + 1);
      if (delay !== undefined) return delay;
    }
    return undefined;
  }
  if (typeof value !== 'object') return undefined;
  const record = value as RecordValue;
  for (const [key, entry] of Object.entries(record)) {
    const lower = key.toLowerCase();
    if (lower === 'retrydelay' || lower === 'retry_after' || lower === 'retryafter') {
      if (typeof entry === 'string') {
        const parsed = parseRetryDelay(entry);
        if (parsed !== undefined) return parsed;
      } else if (typeof entry === 'number' && Number.isFinite(entry) && entry >= 0) {
        return lower.includes('ms') ? Math.round(entry) : Math.round(entry * 1000);
      }
    }
    const nested = findRetryDelay(entry, depth + 1);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function hasTypeFragment(value: unknown, fragment: string, depth = 0): boolean {
  if (depth > 6 || value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.some((item) => hasTypeFragment(item, fragment, depth + 1));
  if (typeof value !== 'object') return false;
  const record = value as RecordValue;
  for (const [key, entry] of Object.entries(record)) {
    if (
      (key === '@type' || key.toLowerCase() === 'type' || key.toLowerCase() === 'reason') &&
      typeof entry === 'string' &&
      entry.toLowerCase().includes(fragment.toLowerCase())
    ) {
      return true;
    }
    if (hasTypeFragment(entry, fragment, depth + 1)) return true;
  }
  return false;
}

const CONTEXT_OVERFLOW_TEXT = [
  /context length/i,
  /context window/i,
  /maximum context/i,
  /prompt is too long/i,
  /input is too long/i,
  /too many tokens/i,
  /token limit exceeded/i,
  /request_too_large/i,
  /exceeds the maximum/i,
];
const CONTEXT_OVERFLOW_EXCLUSIONS = [/rate[-_\s]?limit/i, /too many requests/i, /throttl/i, /quota/i];
const PAYLOAD_TOO_LARGE_TEXT = /request entity too large|payload too large|request too large/i;
const QUOTA_CODES = new Set([
  'insufficient_quota',
  'usage_not_included',
  'billing_error',
  'budget_exceeded',
  'credit_limit_exceeded',
  'free_usage_limit',
  'freeusagelimiterror',
  'budgetlimiterror',
  'gousagelimiterror',
]);
const QUOTA_TEXT = /insufficient[-_\s]?quota|(?<!token_)quota[-_\s]?exceeded|billing|usage limit|credit limit|free tier/i;
const AUTH_CODES = new Set([
  'authentication_error',
  'permission_error',
  'permission_denied',
  'api_key_invalid',
  'unauthenticated',
]);
const AUTH_TEXT = /invalid api key|incorrect api key|authentication|unauthorized|permission denied/i;
const RATE_LIMIT_TEXT = /rate[-_\s]?limit|too[_\s]?many[_\s]?requests|throttl|resource[_ ]exhausted|slow down/i;
const CONTENT_POLICY_CODES = new Set([
  'content_filter',
  'content_moderation',
  'responsibleaipolicyviolation',
  'content_policy_violation',
  'image_content_policy_violation',
  'cyber_policy',
  'refusal',
  'datainspectionfailed',
  'moderation_blocked',
  'safety',
  'prohibited_content',
  'blocklist',
  'image_safety',
  'content_blocked',
]);
const CONTENT_POLICY_TEXT =
  /violating our usage policy|blocked by content filtering|content[-_\s]?policy|safety system|unsafe or sensitive|terms of use/i;
const SERVER_CODES = new Set([
  'api_error',
  'internal_error',
  'internalserverexception',
  'modelstreamerrorexception',
  'overloaded_error',
  'server_error',
  'server_is_overloaded',
  'slow_down',
  'serviceunavailableexception',
  'unavailable',
]);
const SERVER_TEXT =
  /overloaded|at capacity|temporarily unavailable|service[-_\s]?unavailable|server[-_\s]?error|internal[-_\s]?error|try again|retry the request|resource[_ ]exhausted/i;
const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'UND_ERR_SOCKET',
]);
const NETWORK_TEXT =
  /fetch failed|network|econnreset|econnrefused|enotfound|eai_again|etimedout|socket hang up|epipe|enetunreach|ehostunreach|enetdown/i;

function causeCode(cause: unknown, depth = 0): string | undefined {
  if (!cause || depth > 5) return undefined;
  if (cause instanceof Error && 'code' in cause) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  if (typeof cause === 'object' && cause !== null) {
    const record = cause as RecordValue;
    if (typeof record.code === 'string') return record.code;
    const nested = causeCode(record.cause, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

function causeText(cause: unknown): string {
  if (cause instanceof Error) return `${cause.message} ${causeCode(cause) ?? ''}`.trim();
  return cause === undefined ? '' : String(cause);
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export interface FailureInput {
  provider: string;
  model: string;
  phase?: 'request' | 'stream';
  status?: number;
  headers?: Headers | Record<string, string>;
  body?: string;
  data?: unknown;
  code?: string;
  message?: string;
  aborted?: boolean;
  cause?: unknown;
}

const KIND_LABEL: Record<LLMFailureKind, string> = {
  rate_limit: 'rate limited',
  quota: 'quota exhausted',
  auth: 'authentication failed',
  invalid_request: 'rejected the request',
  context_overflow: 'context window exceeded',
  content_policy: 'blocked by content policy',
  server: 'server error',
  timeout: 'timed out',
  network: 'cannot reach the endpoint',
  aborted: 'request cancelled',
  invalid_output: 'returned an invalid stream',
  unknown: 'request failed',
};

function errorMessage(input: FailureInput, kind: LLMFailureKind, detail: string | undefined): string {
  const status = input.status === undefined ? '' : ` (HTTP ${input.status})`;
  const detailText = detail ? `: ${truncate(detail, 300)}` : '';
  return `opsh: ${input.provider} ${KIND_LABEL[kind]}${status}${detailText}`;
}

/** Turn a provider HTTP/stream failure into the one error shape used everywhere else. */
export function classifyFailure(input: FailureInput): LLMError {
  const data = input.data ?? parseJsonObject(input.body);
  const body = input.body ?? (data === undefined ? undefined : safeJson(data));
  const detail = input.message ?? detailFrom(data) ?? detailFrom(parseJsonObject(body));
  const causeDetail = detail ?? (causeText(input.cause) || undefined);
  const codes = [
    ...(input.code ? [input.code] : []),
    ...collectCodes(data),
    ...collectCodes(parseJsonObject(body)),
    ...collectCodes(input.message),
  ].map((code) => code.toLowerCase());
  const text = [input.message ?? '', detail ?? '', body ?? '', causeText(input.cause)]
    .filter(Boolean)
    .join('\n');
  const status = input.status;
  const retryAfterMs =
    findRetryDelay(data) ??
    findRetryDelay(parseJsonObject(input.message)) ??
    retryAfterFromHeaders(input.headers);
  const clientScoped = status === undefined || (status >= 400 && status < 500);
  const hasCode = (set: Set<string>): boolean => codes.some((code) => set.has(code));

  const make = (kind: LLMFailureKind, overrideDetail = causeDetail): LLMError =>
    new LLMError(errorMessage(input, kind, overrideDetail), {
      provider: input.provider,
      model: input.model,
      kind,
      phase: input.phase ?? 'request',
      ...(status !== undefined ? { status } : {}),
      ...(codes[0] ? { code: codes[0] } : {}),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(overrideDetail ? { detail: overrideDetail } : {}),
      ...(input.cause !== undefined ? { cause: input.cause } : {}),
    });

  if (input.aborted) return make('aborted');

  if (
    status === 401 ||
    status === 403 ||
    hasCode(AUTH_CODES) ||
    (status === 400 && AUTH_TEXT.test(text))
  ) {
    return make('auth');
  }

  const quotaFailure = hasTypeFragment(data, 'QuotaFailure');
  const rateLimitCode = codes.some(
    (code) =>
      code.includes('rate_limit') ||
      code === 'too_many_requests' ||
      code === 'throttlingexception' ||
      code === 'resource_exhausted',
  );
  if (
    status === 402 ||
    hasCode(QUOTA_CODES) ||
    (status === 429 && quotaFailure && retryAfterMs === undefined) ||
    (status === 429 && QUOTA_TEXT.test(text) && !rateLimitCode && retryAfterMs === undefined)
  ) {
    return make('quota');
  }

  if (hasCode(CONTENT_POLICY_CODES) || (clientScoped && CONTENT_POLICY_TEXT.test(text))) {
    return make('content_policy');
  }

  if (
    status === 429 ||
    rateLimitCode ||
    RATE_LIMIT_TEXT.test(text)
  ) {
    return make('rate_limit');
  }

  if (status === 408) return make('timeout');

  if (
    status === 409 ||
    status === 425 ||
    (status !== undefined && status >= 500) ||
    hasCode(SERVER_CODES) ||
    ((status === undefined || status < 400) && SERVER_TEXT.test(text))
  ) {
    return make('server');
  }

  if (
    clientScoped &&
    (codes.some((code) => code === 'context_length_exceeded' || code === 'model_context_window_exceeded') ||
      CONTEXT_OVERFLOW_TEXT.some((pattern) => pattern.test(text)) &&
        !CONTEXT_OVERFLOW_EXCLUSIONS.some((pattern) => pattern.test(text)))
  ) {
    return make('context_overflow');
  }

  if (status === 413 || PAYLOAD_TOO_LARGE_TEXT.test(text)) return make('invalid_request');

  if (status !== undefined && status >= 400 && status < 500) return make('invalid_request');

  const networkCode = causeCode(input.cause);
  if (
    (networkCode !== undefined && NETWORK_CODES.has(networkCode)) ||
    (status === undefined && NETWORK_TEXT.test(text))
  ) {
    return make('network');
  }

  return make('unknown');
}

function safeJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/** Short text for the retry line in the TUI. */
export function describeRetry(error: LLMError): string {
  const status = error.status === undefined ? '' : ` (HTTP ${error.status})`;
  return `${error.provider} ${KIND_LABEL[error.kind]}${status}`;
}

/** Actionable terminal message for a task summary. */
export function describeFailure(error: LLMError): string {
  const hint = (() => {
    switch (error.kind) {
      case 'rate_limit':
        return ' Retry later or switch models with /models.';
      case 'quota':
        return ' Retrying will not help; check usage or billing, or switch models with /models.';
      case 'auth':
        return ' Update the key with /models.';
      case 'timeout':
        return ' The request was cancelled; check the network or increase llm.requestTimeoutMs / llm.retryMaxElapsedMs.';
      case 'network':
        return ' Check the network or proxy configuration.';
      case 'invalid_output':
        return ' The provider ended the stream unexpectedly.';
      case 'context_overflow':
        return ' opsh could not compact the request enough to fit the model window; clear context with /clear or switch models.';
      case 'content_policy':
        return ' Adjust the request and try again.';
      default:
        return '';
    }
  })();
  return `${error.message}${hint}`;
}
