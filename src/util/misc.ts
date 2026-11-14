import { randomBytes } from 'node:crypto';

export function newTaskId(): string {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `task_${ts}_${randomBytes(4).toString('hex')}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run an async mapper with a fixed concurrency limit. Preserves input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function truncateMiddle(text: string, maxBytes: number): { text: string; truncated: boolean; originalBytes: number } {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return { text, truncated: false, originalBytes: bytes };
  const head = Math.floor(maxBytes * 0.7);
  const tail = Math.max(0, maxBytes - head);
  // Byte slicing can split UTF-8. Buffer.toString replaces the partial edge safely.
  const headText = Buffer.from(text, 'utf8').subarray(0, head).toString('utf8').replace(/\uFFFD$/, '');
  const tailText = tail > 0 ? Buffer.from(text, 'utf8').subarray(bytes - tail).toString('utf8').replace(/^\uFFFD/, '') : '';
  return {
    text: `${headText}\n… [output truncated: ${bytes - maxBytes} bytes omitted of ${bytes}] …\n${tailText}`,
    truncated: true,
    originalBytes: bytes,
  };
}

export function deepMerge<T>(base: T, override: unknown): T {
  if (override === undefined || override === null) return base;
  if (Array.isArray(base) || Array.isArray(override)) return override as T;
  if (typeof base === 'object' && base !== null && typeof override === 'object' && override !== null) {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
      out[key] = key in out ? deepMerge(out[key], value) : value;
    }
    return out as T;
  }
  return override as T;
}

export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}
