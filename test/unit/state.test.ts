import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadState, parseState, saveState } from '../../src/config/state.js';

describe('persisted UI state', () => {
  it('accepts the active model and valid per-model efforts', () => {
    expect(
      parseState({
        activeModel: 'deepseek-vllm',
        effortByModel: {
          'deepseek-vllm': 'high',
          claude: 'default',
          broken: 'extreme',
          invalid: 3,
        },
      }),
    ).toEqual({
      activeModel: 'deepseek-vllm',
      effortByModel: {
        'deepseek-vllm': 'high',
        claude: 'default',
      },
    });
  });

  it('ignores invalid shapes and empty values', () => {
    expect(parseState(null)).toEqual({});
    expect(parseState('not an object')).toEqual({});
    expect(parseState({ activeModel: 4, effortByModel: [] })).toEqual({});
    expect(parseState({ activeModel: '', effortByModel: {} })).toEqual({});
  });

  it('round-trips through state.json', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-state-'));
    const previous = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = dir;
    try {
      await saveState({
        activeModel: 'deepseek-vllm',
        effortByModel: { 'deepseek-vllm': 'high', claude: 'default' },
      });
      await expect(loadState()).resolves.toEqual({
        activeModel: 'deepseek-vllm',
        effortByModel: { 'deepseek-vllm': 'high', claude: 'default' },
      });
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
