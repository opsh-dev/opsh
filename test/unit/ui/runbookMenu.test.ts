import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../../src/ui/AppController.js';
import type { MenuState } from '../../../src/ui/menu/types.js';

const originalConfig = process.env.XDG_CONFIG_HOME;

afterEach(() => {
  vi.useRealTimers();
  if (originalConfig === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = originalConfig;
});

async function fixtureRunbooks(names: string[]): Promise<{ root: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-runbook-menu-'));
  process.env.XDG_CONFIG_HOME = path.join(root, 'config');
  const dir = path.join(root, 'config', 'opsh', 'runbooks');
  await fs.mkdir(dir, { recursive: true });
  for (const name of names) {
    await fs.writeFile(
      path.join(dir, `${name}.yaml`),
      `version: 2\nname: ${name}\nsteps:\n  - name: check\n    command: uptime\n`,
    );
  }
  return { root };
}

function runbookMenu(names: string[]): MenuState {
  return {
    kind: 'runbook',
    title: 'Runbooks',
    items: names.map((name) => ({ id: name, label: name })),
    index: 0,
    multiple: false,
    selected: [],
  };
}

describe('runbook delete shortcut', () => {
  it('arms the selected runbook on first Ctrl+D and deletes it on the second', async () => {
    const { root } = await fixtureRunbooks(['deploy', 'rotate']);
    try {
      const controller = new AppController();
      controller.update({ menu: runbookMenu(['deploy', 'rotate']) });

      controller.runbookShortcuts.runbookDeleteShortcut();
      expect(controller.getSnapshot().menu?.danger).toBe('deploy');
      expect(await fs.stat(path.join(root, 'config', 'opsh', 'runbooks', 'deploy.yaml'))).toBeTruthy();

      controller.runbookShortcuts.runbookDeleteShortcut();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await expect(
        fs.stat(path.join(root, 'config', 'opsh', 'runbooks', 'deploy.yaml')),
      ).rejects.toThrow();
      expect(controller.getSnapshot().menu?.kind).toBe('runbook');
      expect(controller.getSnapshot().menu?.danger).toBeUndefined();
      expect(controller.getSnapshot().menu?.items.map((item) => item.id)).toEqual(['rotate']);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('clears the red row when the two-second window expires', async () => {
    const { root } = await fixtureRunbooks(['deploy']);
    try {
      vi.useFakeTimers();
      const controller = new AppController();
      controller.update({ menu: runbookMenu(['deploy']) });
      controller.runbookShortcuts.runbookDeleteShortcut();
      expect(controller.getSnapshot().menu?.danger).toBe('deploy');
      vi.advanceTimersByTime(2_001);
      expect(controller.getSnapshot().menu?.danger).toBeUndefined();
      controller.runbookShortcuts.runbookDeleteShortcut();
      expect(controller.getSnapshot().menu?.danger).toBe('deploy');
      controller.closeMenu();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('re-arms a different runbook instead of deleting the first one', async () => {
    const { root } = await fixtureRunbooks(['deploy', 'rotate']);
    try {
      const controller = new AppController();
      controller.update({ menu: runbookMenu(['deploy', 'rotate']) });
      controller.runbookShortcuts.runbookDeleteShortcut();
      controller.menu.move(1);
      controller.runbookShortcuts.runbookDeleteShortcut();
      expect(controller.getSnapshot().menu?.danger).toBe('rotate');
      expect(
        await fs.stat(path.join(root, 'config', 'opsh', 'runbooks', 'deploy.yaml')),
      ).toBeTruthy();
      expect(
        await fs.stat(path.join(root, 'config', 'opsh', 'runbooks', 'rotate.yaml')),
      ).toBeTruthy();
      controller.closeMenu();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
