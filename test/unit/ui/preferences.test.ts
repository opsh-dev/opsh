import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadState, type OpshState } from '../../../src/config/state.js';
import { UiPreferences } from '../../../src/ui/preferences.js';
import { DEFAULT_THEME_ID } from '../../../src/ui/theme.js';

const tempDirs: string[] = [];
let previousDataHome: string | undefined;

async function withDataDir(): Promise<void> {
  previousDataHome = process.env.XDG_DATA_HOME;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-prefs-'));
  tempDirs.push(dir);
  process.env.XDG_DATA_HOME = dir;
}

afterEach(async () => {
  if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = previousDataHome;
  previousDataHome = undefined;
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('UI preferences', () => {
  it('sanitizes persisted values and falls back to the default theme', () => {
    const prefs = new UiPreferences({
      theme: 'not-a-theme',
      sidebarWidth: 42,
      sidebarHidden: true,
      activeModel: 'local',
    } as OpshState);
    expect(prefs.theme).toBe(DEFAULT_THEME_ID);
    expect(prefs.sidebarWidth).toBe(42);
    expect(prefs.sidebarHidden).toBe(true);
    expect(prefs.activeModel).toBe('local');
  });

  it('coalesces updates and persists theme, sidebar, and session preferences', async () => {
    await withDataDir();
    const prefs = new UiPreferences();
    prefs.setTheme('nord');
    prefs.setSidebarWidth(31.6);
    prefs.setSidebarWidth(32);
    prefs.setSidebarHidden(true);
    prefs.setSession('cloud', { cloud: 'high' });
    await prefs.flush();

    await expect(loadState()).resolves.toEqual({
      theme: 'nord',
      sidebarWidth: 32,
      sidebarHidden: true,
      activeModel: 'cloud',
      effortByModel: { cloud: 'high' },
    });
  });
});
