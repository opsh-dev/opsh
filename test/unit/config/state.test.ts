import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadState, parseState, saveState } from '../../../src/config/state.js';

describe('persisted UI state', () => {
  it('accepts the active model, valid per-model efforts, and a theme', () => {
    expect(
      parseState({
        activeModel: 'deepseek-vllm',
        effortByModel: {
          'deepseek-vllm': 'high',
          claude: 'default',
          broken: 'extreme',
          invalid: 3,
        },
        theme: 'nord',
        sidebarWidth: 30.4,
        sidebarHidden: true,
      }),
    ).toEqual({
      activeModel: 'deepseek-vllm',
      effortByModel: {
        'deepseek-vllm': 'high',
        claude: 'default',
      },
      theme: 'nord',
      sidebarWidth: 30,
      sidebarHidden: true,
    });
  });

  it('ignores invalid shapes and empty values', () => {
    expect(parseState(null)).toEqual({});
    expect(parseState('not an object')).toEqual({});
    expect(
      parseState({
        activeModel: 4,
        effortByModel: [],
        theme: 7,
        sidebarWidth: 'wide',
        sidebarHidden: 'yes',
      }),
    ).toEqual({});
    expect(
      parseState({
        activeModel: '',
        effortByModel: {},
        theme: '',
        sidebarWidth: -1,
        sidebarHidden: false,
      }),
    ).toEqual({ sidebarHidden: false });
  });

  it('keeps only valid closed session ids', () => {
    expect(
      parseState({
        hiddenSessions: ['ses_abc_123', 'not-a-session', 42, 'ses_def_456'],
      }).hiddenSessions,
    ).toEqual(['ses_abc_123', 'ses_def_456']);
  });

  it('keeps open tab ids in order and preserves an empty list', () => {
    expect(
      parseState({
        openSessions: ['ses_bbb_222', 'not-a-session', 42, 'ses_aaa_111', 'ses_bbb_222'],
      }).openSessions,
    ).toEqual(['ses_bbb_222', 'ses_aaa_111']);
    expect(parseState({ openSessions: [] }).openSessions).toEqual([]);
  });

  it('round-trips through state.json', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-state-'));
    const previous = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = dir;
    try {
      await saveState({
        activeModel: 'deepseek-vllm',
        effortByModel: { 'deepseek-vllm': 'high', claude: 'default' },
        theme: 'gruvbox',
        sidebarWidth: 28,
        sidebarHidden: false,
      });
      await expect(loadState()).resolves.toEqual({
        activeModel: 'deepseek-vllm',
        effortByModel: { 'deepseek-vllm': 'high', claude: 'default' },
        theme: 'gruvbox',
        sidebarWidth: 28,
        sidebarHidden: false,
      });
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
