import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

interface SourceFile {
  /** Absolute path. */
  file: string;
  /** Path relative to `src`, without extension, using `/` separators. */
  id: string;
  /** Import specifiers found in the file. */
  imports: string[];
}

async function listSources(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listSources(full)));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
}

function importSpecifiers(source: string): string[] {
  const specs = new Set<string>();
  const patterns = [
    /from\s+['"]([^'"]+)['"]/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /import\s+['"]([^'"]+)['"]/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specs.add(match[1]!);
  }
  return [...specs];
}

function moduleId(file: string): string {
  return path.relative(SRC, file).replace(/\\/g, '/').replace(/\.(ts|tsx)$/, '');
}

function resolveRelative(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  return moduleId(path.resolve(path.dirname(from), specifier.replace(/\.(js|jsx|ts|tsx)$/, '')));
}

async function scanSources(): Promise<SourceFile[]> {
  const files = await listSources(SRC);
  return Promise.all(
    files.map(async (file) => ({
      file,
      id: moduleId(file),
      imports: importSpecifiers(await fs.readFile(file, 'utf8')),
    })),
  );
}

function violations(
  sources: readonly SourceFile[],
  predicate: (source: SourceFile, target: string) => boolean,
): string[] {
  const found: string[] = [];
  for (const source of sources) {
    for (const specifier of source.imports) {
      const target = resolveRelative(source.file, specifier);
      if (target !== undefined && predicate(source, target)) {
        found.push(`${source.id} imports ${specifier}`);
      }
    }
  }
  return found;
}

/**
 * Source folders from the bottom up. A folder may import itself and the folders
 * listed before it; `ssh` and `safety` share a level and stay independent.
 * `cli` is the entry layer above the engine; root modules such as `startup`
 * are entry helpers, not layers, and any layer may import them.
 */
const ENGINE_LAYERS: readonly (readonly string[])[] = [
  ['util'],
  ['schema'],
  ['llm'],
  ['config'],
  ['core'],
  ['safety', 'ssh'],
  ['tools'],
  ['agent'],
  ['protocol'],
  ['server', 'client'],
  ['update'],
  ['cli'],
];

function folderOf(id: string): string {
  return id.split('/')[0]!;
}

function engineLevel(folder: string): number {
  return ENGINE_LAYERS.findIndex((folders) => folders.includes(folder));
}

/** Modules that may import the controller facade. */
const FACADE_CLIENTS = ['ui/App', 'ui/input/keys'];

/** Stateful UI modules besides `*Controller`. Only the facade constructs them. */
const STATEFUL_MODULES = [
  'ui/agentRuntime',
  'ui/input/commands',
  'ui/menu/menuDefinitions',
  'ui/modelSession',
  'ui/preferences',
  'ui/reports',
  'ui/session/sessionShortcuts',
  'ui/store',
  'ui/transcript/transcriptStream',
];

/** Non-component modules that may import React or OpenTUI. */
const FRAMEWORK_MODULES = ['ui/App', 'ui/input/clipboard', 'ui/input/keys'];

/** Pure modules the shared UI contracts may import. */
const CONTRACT_DEPENDENCIES = ['ui/format', 'ui/hosts/hostActions', 'ui/hosts/hostForm', 'ui/theme'];

function isUi(id: string): boolean {
  return id.startsWith('ui/');
}

function isComponent(id: string): boolean {
  return id.startsWith('ui/components/');
}

function isStateful(id: string): boolean {
  return /Controller$/.test(id) || STATEFUL_MODULES.includes(id);
}

/** Shared data shapes: `ui/state` and each feature's `types`. */
function isContract(id: string): boolean {
  return id === 'ui/state' || (/^ui\/.+\/types$/.test(id) && !id.startsWith('ui/theme/'));
}

describe('architecture boundaries', () => {
  it('names only modules that exist', async () => {
    const ids = new Set((await scanSources()).map((source) => source.id));
    const named = [
      'ui/AppController',
      'ui/state',
      ...FACADE_CLIENTS,
      ...STATEFUL_MODULES,
      ...FRAMEWORK_MODULES,
      ...CONTRACT_DEPENDENCIES,
    ];
    expect(
      named.filter((id) => !ids.has(id)),
      'update these rules when a module moves',
    ).toEqual([]);
  });

  it('assigns every source folder to a layer', async () => {
    const folders = (await scanSources())
      .filter((source) => source.id.includes('/'))
      .map((source) => folderOf(source.id));
    expect([...new Set(folders)].sort()).toEqual([...ENGINE_LAYERS.flat(), 'ui'].sort());
  });

  it('keeps engine folders layered and independent of the UI', async () => {
    const sources = await scanSources();
    const found = violations(sources, (source, target) => {
      // Root entry modules (`cli.ts`, `startup.ts`) are not layers.
      if (!source.id.includes('/')) return false;
      const from = folderOf(source.id);
      const to = folderOf(target);
      const level = engineLevel(from);
      if (level < 0 || from === to) return false;
      // Root entry modules such as `startup` are helpers, not layers.
      if (!target.includes('/')) return false;
      const targetLevel = engineLevel(to);
      return targetLevel < 0 || targetLevel >= level;
    });
    expect(found, 'engine folders may only import lower layers').toEqual([]);
  });

  it('keeps the daemon server out of the UI', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) => isUi(source.id) && folderOf(target) === 'server',
    );
    expect(found, 'the TUI talks to the daemon through src/client only').toEqual([]);
  });

  it('keeps the CLI layer out of the UI', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) => isUi(source.id) && folderOf(target) === 'cli',
    );
    expect(found, 'shared TUI/CLI modules belong above client, not in src/cli').toEqual([]);
  });

  it('keeps the controller facade at the top of the UI', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) =>
        target === 'ui/AppController' && isUi(source.id) && !FACADE_CLIENTS.includes(source.id),
    );
    expect(found, 'only App.tsx and keys.ts may import AppController').toEqual([]);
  });

  it('keeps render modules and pure logic independent of stateful modules', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) =>
        isUi(source.id) &&
        !isStateful(source.id) &&
        !FACADE_CLIENTS.includes(source.id) &&
        isStateful(target),
    );
    expect(found, 'components and models must receive state and callbacks').toEqual([]);
  });

  it('keeps components out of non-render modules', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) =>
        isComponent(target) && !isComponent(source.id) && source.id !== 'ui/App',
    );
    expect(found, 'only App.tsx and components may import components').toEqual([]);
  });

  it('keeps shared UI contracts at the bottom of the UI graph', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) =>
        isContract(source.id) &&
        isUi(target) &&
        !isContract(target) &&
        !CONTRACT_DEPENDENCIES.includes(target),
    );
    expect(found, 'state.ts and feature types.ts must stay at the bottom').toEqual([]);
  });

  it('keeps UI color literals in the theme module', async () => {
    const files = await listSources(path.join(SRC, 'ui'));
    const found: string[] = [];
    for (const file of files) {
      if (moduleId(file) === 'ui/theme') continue;
      const source = await fs.readFile(file, 'utf8');
      if (/#[0-9a-fA-F]{6}\b/.test(source) || /\bfg=["'](?:red|green|blue|yellow|white|black|gray|grey|cyan|magenta)["']/.test(source)) {
        found.push(moduleId(file));
      }
    }
    expect(found, 'panels must read colors from ui/theme.ts').toEqual([]);
  });

  it('keeps literal color props and border styles out of panels', async () => {
    const files = await listSources(path.join(SRC, 'ui'));
    const colorProps =
      /(?:fg|bg|backgroundColor|borderColor|cursorColor|selectionBg|selectionFg|textColor|focusedTextColor|selectedBackgroundColor|selectedTextColor)=["'][^"']+["']/;
    const found: string[] = [];
    for (const file of files) {
      if (['ui/theme', 'ui/design'].includes(moduleId(file))) continue;
      const source = await fs.readFile(file, 'utf8');
      if (colorProps.test(source)) found.push(moduleId(file));
      if (
        !file.endsWith('/components/OverlayFrame.tsx') &&
        !file.endsWith('/components/Modal.tsx') &&
        /borderStyle=["']/.test(source)
      ) {
        found.push(`${moduleId(file)} (borderStyle literal)`);
      }
    }
    expect(found, 'use theme tokens and BORDER_STYLE instead of literal style props').toEqual([]);
  });

  it('keeps the controller layer free of React and OpenTUI', async () => {
    const sources = await scanSources();
    const found: string[] = [];
    for (const source of sources) {
      if (!isUi(source.id)) continue;
      if (FRAMEWORK_MODULES.includes(source.id) || isComponent(source.id)) continue;
      for (const specifier of source.imports) {
        if (/^(?:react|@opentui\/(?:core|react))(?:\/|$)/.test(specifier)) {
          found.push(`${source.id} imports ${specifier}`);
        }
      }
    }
    expect(
      found,
      'only App.tsx, clipboard.ts, keys.ts, and components may import React or OpenTUI',
    ).toEqual([]);
  });
});
