import gruvbox from './assets/gruvbox.json' with { type: 'json' };
import light from './assets/light.json' with { type: 'json' };
import midnight from './assets/midnight.json' with { type: 'json' };
import minimal from './assets/minimal.json' with { type: 'json' };
import nord from './assets/nord.json' with { type: 'json' };
import opsh from './assets/opsh.json' with { type: 'json' };
import { rgbToHex } from './color.js';
import { parseThemeDocument, resolveThemeDocument } from './resolve.js';
import { generateSystemDocument, type TerminalPalette } from './system.js';
import type { Mode, ResolvedTheme, ThemeDocument } from './types.js';

export type ThemeSource = 'builtin' | 'custom' | 'system';

export interface ThemeEntry {
  id: string;
  label: string;
  description: string;
  source: ThemeSource;
  document: ThemeDocument;
  model: ResolvedTheme;
}

export interface ThemeMeta {
  id: string;
  label: string;
  description: string;
  document: ThemeDocument;
}

export const DEFAULT_THEME_ID = 'opsh';

const BUILTIN_META: ReadonlyArray<Omit<ThemeMeta, 'document'>> = [
  { id: 'opsh', label: 'opsh', description: 'warm dark, the default' },
  { id: 'midnight', label: 'midnight', description: 'deep blue with cool highlights' },
  { id: 'nord', label: 'nord', description: 'arctic blue-gray, balanced contrast' },
  { id: 'gruvbox', label: 'gruvbox', description: 'warm retro with a golden accent' },
  { id: 'light', label: 'light', description: 'paper background for bright rooms' },
  { id: 'minimal', label: 'minimal', description: 'ANSI-friendly, minimal color' },
];

const BUILTIN_DOCUMENTS: Record<string, ThemeDocument> = {
  opsh: opsh as ThemeDocument,
  midnight: midnight as ThemeDocument,
  nord: nord as ThemeDocument,
  gruvbox: gruvbox as ThemeDocument,
  light: light as ThemeDocument,
  minimal: minimal as ThemeDocument,
};

function fallbackSystemDocument(): ThemeDocument {
  return generateSystemDocument({
    palette: [],
    defaultForeground: rgbToHex({ r: 238, g: 238, b: 238 }),
    defaultBackground: rgbToHex({ r: 10, g: 10, b: 10 }),
  });
}

const custom = new Map<string, ThemeEntry>();
let systemEntry: ThemeEntry = entryForDocument(
  'system',
  'system',
  'generated from the terminal palette',
  'system',
  fallbackSystemDocument(),
);
const listeners = new Set<() => void>();
let revision = 0;
let entriesCache: ThemeEntry[] | undefined;
const modelViews = new Map<string, ResolvedTheme>();

function entryForDocument(
  id: string,
  label: string,
  description: string,
  source: ThemeSource,
  document: ThemeDocument,
): ThemeEntry {
  const model = resolveThemeDocument(document);
  return {
    id,
    label,
    description,
    source,
    document,
    model,
  };
}

function builtinEntries(): ThemeEntry[] {
  return BUILTIN_META.map((meta) =>
    entryForDocument(meta.id, meta.label, meta.description, 'builtin', BUILTIN_DOCUMENTS[meta.id]!),
  );
}

const BUILTIN_ENTRIES = builtinEntries();

function allEntries(): ThemeEntry[] {
  if (entriesCache) return entriesCache;
  const builtins = BUILTIN_ENTRIES.map((entry) => custom.get(entry.id) ?? entry);
  const extras = [...custom.values()]
    .filter((entry) => !BUILTIN_META.some((meta) => meta.id === entry.id))
    .sort((left, right) => left.id.localeCompare(right.id));
  entriesCache = [...builtins, ...extras, systemEntry];
  return entriesCache;
}

export function themes(): readonly ThemeEntry[] {
  return allEntries();
}

export function hasTheme(id: string): boolean {
  return allEntries().some((entry) => entry.id === id);
}

export function isThemeId(value: unknown): value is string {
  return typeof value === 'string' && hasTheme(value);
}

export function themeEntryFor(id: string): ThemeEntry | undefined {
  return allEntries().find((entry) => entry.id === id) ?? allEntries()[0];
}

export function themeDocumentFor(id: string): ThemeDocument {
  return (themeEntryFor(id) ?? allEntries()[0]!).document;
}

export function themeModelFor(id: string, mode?: Mode): ResolvedTheme {
  const entry = themeEntryFor(id) ?? allEntries()[0]!;
  if (!mode) return entry.model;
  const key = `${entry.id}:${mode}`;
  const cached = modelViews.get(key);
  if (cached) return cached;
  const model = resolveThemeDocument(entry.document, mode);
  modelViews.set(key, model);
  return model;
}

export function themeModeFor(id: string): Mode {
  return themeModelFor(id).mode;
}

export function themeRevision(): number {
  return revision;
}

export function subscribeThemes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function invalidate(): void {
  revision += 1;
  entriesCache = undefined;
  modelViews.clear();
  for (const listener of listeners) listener();
}

export interface CustomThemeResult {
  loaded: string[];
  warnings: string[];
}

/** Replace the custom theme set. Invalid documents are skipped with a warning. */
export function setCustomThemes(records: Record<string, unknown>): CustomThemeResult {
  const loaded: string[] = [];
  const warnings: string[] = [];
  const next = new Map<string, ThemeEntry>();
  for (const [id, source] of Object.entries(records)) {
    if (!id.trim()) {
      warnings.push('Ignored a theme file with an empty name.');
      continue;
    }
    try {
      const document = parseThemeDocument(source, id);
      const meta = BUILTIN_META.find((entry) => entry.id === id);
      next.set(
        id,
        entryForDocument(
          id,
          document.name ?? meta?.label ?? id,
          document.description ?? meta?.description ?? 'custom theme',
          'custom',
          document,
        ),
      );
      loaded.push(id);
    } catch (error) {
      warnings.push((error as Error).message);
    }
  }
  custom.clear();
  for (const [id, entry] of next) custom.set(id, entry);
  invalidate();
  return { loaded: loaded.sort(), warnings };
}

/** Update the terminal-derived system theme. */
export function setSystemThemeFromPalette(colors: TerminalPalette): void {
  try {
    const document = generateSystemDocument(colors);
    systemEntry = entryForDocument('system', 'system', 'generated from the terminal palette', 'system', document);
    invalidate();
  } catch {
    // Keep the previous system theme when the terminal reports unusable colors.
  }
}
