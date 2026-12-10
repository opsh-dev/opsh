import fs from 'node:fs/promises';
import path from 'node:path';
import { promptHistoryPath } from '../../util/paths.js';

/** Keep the same bounded history across tabs, sessions, and restarts. */
export const MAX_PROMPT_HISTORY = 100;

function eligible(text: string): boolean {
  const trimmed = text.trimStart();
  return Boolean(trimmed) && !trimmed.startsWith('/');
}

function normalize(entries: readonly string[]): string[] {
  const kept: string[] = [];
  for (const entry of entries) {
    if (!eligible(entry)) continue;
    if (kept[kept.length - 1] === entry) continue;
    kept.push(entry);
  }
  return kept.slice(-MAX_PROMPT_HISTORY);
}

/** Parse JSONL history, ignoring empty or corrupt lines. */
export function parsePromptHistory(text: string): string[] {
  const entries: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === 'string') entries.push(value);
    } catch {
      // A partially written or hand-edited line must not discard the rest.
    }
  }
  return normalize(entries);
}

/** Append one submitted prompt, skipping slash commands and identical consecutive entries. */
export function pushPromptHistory(entries: readonly string[], text: string): string[] {
  if (!eligible(text)) return entries as string[];
  if (entries[entries.length - 1] === text) return entries as string[];
  return [...entries, text].slice(-MAX_PROMPT_HISTORY);
}

export async function loadPromptHistory(): Promise<string[]> {
  try {
    return parsePromptHistory(await fs.readFile(promptHistoryPath(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function appendPromptHistory(text: string): Promise<void> {
  const file = promptHistoryPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, `${JSON.stringify(text)}\n`, { mode: 0o600 });
}

export async function savePromptHistory(entries: readonly string[]): Promise<void> {
  const file = promptHistoryPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  const body = entries.length > 0 ? `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n` : '';
  await fs.writeFile(temporary, body, { mode: 0o600 });
  await fs.rename(temporary, file);
}

/** In-memory history plus a serialized writer so prompts preserve their order. */
export class PromptHistoryStore {
  private entries: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private warned = false;

  constructor(private readonly warn?: (message: string) => void) {}

  get all(): readonly string[] {
    return this.entries;
  }

  async load(): Promise<void> {
    try {
      this.entries = await loadPromptHistory();
    } catch (error) {
      this.warnOnce(`Could not read prompt history: ${(error as Error).message}`);
      this.entries = [];
    }
  }

  append(text: string): void {
    const previous = this.entries;
    const next = pushPromptHistory(previous, text);
    if (next === previous) return;
    this.entries = next;
    const rewrite = previous.length >= MAX_PROMPT_HISTORY;
    this.queue = this.queue
      .then(async () => {
        if (rewrite) await savePromptHistory(next);
        else await appendPromptHistory(text);
      })
      .catch((error) => {
        this.warnOnce(`Could not persist prompt history: ${(error as Error).message}`);
      });
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  private warnOnce(message: string): void {
    if (this.warned) return;
    this.warned = true;
    this.warn?.(message);
  }
}
