export function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return { _raw_arguments: raw };
  }
}

export type SseLineResult =
  | { kind: 'data'; data: string }
  | { kind: 'done' };

export interface SseLineOptions {
  /** Accept a bare JSON line without the `data:` prefix. */
  allowBareJson?: boolean;
  /** Reject payloads that do not start with `{`; defaults to true. */
  requireJsonObject?: boolean;
}

/** Parse one SSE line into a JSON payload or the stream terminator. */
export function parseSseLine(line: string, options: SseLineOptions = {}): SseLineResult | undefined {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) return undefined;
  const data = trimmed.startsWith('data:')
    ? trimmed.slice(5).trim()
    : options.allowBareJson
      ? trimmed
      : undefined;
  if (!data) return undefined;
  if (data === '[DONE]') return { kind: 'done' };
  if (options.requireJsonObject !== false && !data.startsWith('{')) return undefined;
  return { kind: 'data', data };
}
