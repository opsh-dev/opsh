import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadCustomThemes,
  setCustomThemes,
  themeDocumentFor,
  themeModelFor,
  themes,
} from '../../../../src/ui/theme.js';

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-themes-'));
  tempDirs.push(dir);
  return dir;
}

function customDocument(name: string, background: string): unknown {
  const document = structuredClone(themeDocumentFor('opsh')) as {
    name?: string;
    base: { background: { base: string } };
  };
  document.name = name;
  document.base.background.base = background;
  return document;
}

afterEach(async () => {
  setCustomThemes({});
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('custom theme files', () => {
  it('loads v2 documents from a themes directory', async () => {
    const dir = await tempDir();
    await fs.writeFile(
      path.join(dir, 'paper.json'),
      JSON.stringify(customDocument('Paper', '$hue.neutral.800')),
    );

    const result = await loadCustomThemes({ directories: [dir] });
    expect(result.loaded).toEqual(['paper']);
    expect(result.warnings).toEqual([]);
    expect(themes().some((entry) => entry.id === 'paper' && entry.source === 'custom')).toBe(true);
    expect(themeModelFor('paper').background.base).toBe(themeModelFor('opsh').background.base);
  });

  it('lets later directories override the same theme name', async () => {
    const global = await tempDir();
    const project = await tempDir();
    await fs.writeFile(path.join(global, 'paper.json'), JSON.stringify(customDocument('Global', '#111111')));
    await fs.writeFile(path.join(project, 'paper.json'), JSON.stringify(customDocument('Project', '#222222')));

    const result = await loadCustomThemes({ directories: [global, project] });
    expect(result.loaded).toEqual(['paper']);
    expect(themes().find((entry) => entry.id === 'paper')?.label).toBe('Project');
    expect(themeModelFor('paper').background.base).toBe('#222222');
  });

  it('keeps valid themes when another file is malformed', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'broken.json'), '{ not json');
    await fs.writeFile(path.join(dir, 'paper.json'), JSON.stringify(customDocument('Paper', '#333333')));

    const result = await loadCustomThemes({ directories: [dir] });
    expect(result.loaded).toEqual(['paper']);
    expect(result.warnings.some((warning) => warning.includes('broken.json'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('ignores symlinked theme files', async () => {
    const dir = await tempDir();
    const outside = path.join(await tempDir(), 'outside.json');
    await fs.writeFile(outside, JSON.stringify(customDocument('Outside', '#666666')));
    await fs.symlink(outside, path.join(dir, 'linked.json'));

    const result = await loadCustomThemes({ directories: [dir] });
    expect(result.loaded).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes('Ignored symlink theme'))).toBe(true);
  });

  it('selects the requested mode from a dual-mode custom theme', async () => {
    const dir = await tempDir();
    const document = customDocument('Dual', '#555555') as {
      dark?: unknown;
      light?: unknown;
    };
    document.light = structuredClone(document.dark);
    await fs.writeFile(path.join(dir, 'dual.json'), JSON.stringify(document));

    const result = await loadCustomThemes({ directories: [dir] });
    expect(result.loaded).toEqual(['dual']);
    expect(themeModelFor('dual', 'light').mode).toBe('light');
    expect(themeModelFor('dual', 'dark').mode).toBe('dark');
  });

  it('rejects documents that do not define a mode', async () => {
    const dir = await tempDir();
    const document = customDocument('Paper', '#444444') as {
      dark?: unknown;
      light?: unknown;
    };
    delete document.dark;
    delete document.light;
    await fs.writeFile(path.join(dir, 'paper.json'), JSON.stringify(document));

    const result = await loadCustomThemes({ directories: [dir] });
    expect(result.loaded).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes('must define a dark or light mode'))).toBe(
      true,
    );
  });
});
