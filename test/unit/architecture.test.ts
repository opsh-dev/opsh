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
  predicate: (source: SourceFile, resolved: string, specifier: string) => boolean,
): string[] {
  const found: string[] = [];
  for (const source of sources) {
    for (const specifier of source.imports) {
      const target = resolveRelative(source.file, specifier);
      if (target !== undefined && predicate(source, target, specifier)) {
        found.push(`${source.id} imports ${specifier}`);
      }
    }
  }
  return found;
}

const ENGINE_PREFIXES = ['config/', 'core/', 'llm/', 'safety/', 'ssh/', 'tools/'];

function isUi(id: string): boolean {
  return id === 'ui' || id.startsWith('ui/');
}

describe('architecture boundaries', () => {
  it('keeps the engine independent of the UI', async () => {
    const sources = await scanSources();
    const found = violations(
      sources,
      (source, target) =>
        ENGINE_PREFIXES.some((prefix) => source.id.startsWith(prefix)) && isUi(target),
    );
    expect(found, 'engine modules must not import from src/ui').toEqual([]);
  });

  it('keeps render modules independent of the controller', async () => {
    const sources = await scanSources();
    const renderIds = [
      'ui/theme',
      'ui/format',
      'ui/transcriptModel',
    ];
    const found = violations(
      sources,
      (source, target) =>
        (renderIds.includes(source.id) || source.id.startsWith('ui/components/')) &&
        target === 'ui/AppController',
    );
    expect(found, 'render modules must depend on types/state, not AppController').toEqual([]);
  });

  it('keeps types and state at the bottom of the UI graph', async () => {
    const sources = await scanSources();
    const bottom = ['ui/types', 'ui/state'];
    const controllers = [
      'ui/AppController',
      'ui/agentRuntime',
      'ui/bootstrap',
      'ui/commands',
      'ui/hostController',
      'ui/interactionController',
      'ui/navigationController',
      'ui/reports',
      'ui/store',
      'ui/transcriptStream',
    ];
    const found = violations(
      sources,
      (source, target) => bottom.includes(source.id) && controllers.includes(target),
    );
    expect(found, 'types.ts and state.ts must not import controllers').toEqual([]);
  });

  it('keeps UI color literals in the theme module', async () => {
    const files = await listSources(path.join(SRC, 'ui'));
    const found: string[] = [];
    for (const file of files) {
      if (file.endsWith('/theme.ts')) continue;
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
      if (file.endsWith('/theme.ts') || file.endsWith('/design.ts')) continue;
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
    const frameworkFiles = new Set(['ui/App', 'ui/clipboard', 'ui/keys']);
    const found: string[] = [];
    for (const source of sources) {
      if (!source.id.startsWith('ui/')) continue;
      if (frameworkFiles.has(source.id) || source.id.startsWith('ui/components/')) continue;
      for (const specifier of source.imports) {
        if (
          specifier === 'react' ||
          specifier.startsWith('react/') ||
          specifier === '@opentui/core' ||
          specifier.startsWith('@opentui/core/') ||
          specifier === '@opentui/react' ||
          specifier.startsWith('@opentui/react/')
        ) {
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
