import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_PROMPT_HISTORY,
  PromptHistoryStore,
  loadPromptHistory,
  parsePromptHistory,
  pushPromptHistory,
} from '../../../../src/ui/input/promptHistory.js';
import { promptHistoryPath } from '../../../../src/util/paths.js';

let previousDataHome: string | undefined;
let root: string;

beforeEach(async () => {
  previousDataHome = process.env.XDG_DATA_HOME;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-prompt-history-'));
  process.env.XDG_DATA_HOME = root;
});

afterEach(async () => {
  if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = previousDataHome;
  await fs.rm(root, { recursive: true, force: true });
});

describe('prompt history', () => {
  it('parses JSONL, skips corrupt lines, dedupes consecutive entries, and caps', () => {
    expect(parsePromptHistory('"one"\n\nnot json\n"/status"\n"two"\n"two"\n')).toEqual([
      'one',
      'two',
    ]);
    const many = Array.from({ length: MAX_PROMPT_HISTORY + 5 }, (_, index) =>
      JSON.stringify(`prompt ${index}`),
    ).join('\n');
    const parsed = parsePromptHistory(many);
    expect(parsed).toHaveLength(MAX_PROMPT_HISTORY);
    expect(parsed[0]).toBe('prompt 5');
    expect(parsed.at(-1)).toBe(`prompt ${MAX_PROMPT_HISTORY + 4}`);
  });

  it('appends and dedupes consecutive submissions', () => {
    expect(pushPromptHistory([], '')).toEqual([]);
    expect(pushPromptHistory([], '/status')).toEqual([]);
    expect(pushPromptHistory(['one'], 'one')).toEqual(['one']);
    expect(pushPromptHistory(['one'], 'two')).toEqual(['one', 'two']);
  });

  it('persists history across store instances with mode 0600', async () => {
    const first = new PromptHistoryStore();
    await first.load();
    first.append('first prompt');
    first.append('second\nline');
    first.append('second\nline');
    await first.flush();

    expect((await fs.stat(promptHistoryPath())).mode & 0o777).toBe(0o600);
    const second = new PromptHistoryStore();
    await second.load();
    expect(second.all).toEqual(['first prompt', 'second\nline']);
  });

  it('returns an empty history when the file does not exist', async () => {
    await expect(loadPromptHistory()).resolves.toEqual([]);
  });
});
