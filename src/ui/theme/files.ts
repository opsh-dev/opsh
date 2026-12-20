import fs from 'node:fs/promises';
import path from 'node:path';
import { configDir } from '../../util/paths.js';
import { loadInstalledPackages } from '../../config/packages.js';
import { setCustomThemes, type CustomThemeResult } from './registry.js';

/** Global themes live beside config.yaml; project themes live in `.opsh/themes`. */
export function themeDirectories(cwd = process.cwd()): string[] {
  return [path.join(configDir(), 'themes'), path.join(cwd, '.opsh', 'themes')];
}

export interface ThemeLoadOptions {
  cwd?: string;
  /** Override discovery for tests or callers that already resolved directories. */
  directories?: string[];
}

/**
 * Discover `themes/*.json` documents. Project files override global files with
 * the same name. Invalid JSON or invalid documents become warnings; the rest
 * still load.
 */
export async function loadCustomThemes(options: ThemeLoadOptions = {}): Promise<CustomThemeResult> {
  const warnings: string[] = [];
  let directories = options.directories;
  if (!directories) {
    const base = themeDirectories(options.cwd);
    const loaded = await loadInstalledPackages({ cwd: options.cwd ?? process.cwd() });
    warnings.push(...loaded.warnings);
    const userPackages = loaded.packages
      .filter((entry) => entry.scope === 'user')
      .flatMap((entry) => entry.resources.themes);
    const projectPackages = loaded.packages
      .filter((entry) => entry.scope === 'project')
      .flatMap((entry) => entry.resources.themes);
    directories = [...userPackages, base[0]!, ...projectPackages, base[1]!].filter(
      (entry): entry is string => typeof entry === 'string',
    );
  }
  const records: Record<string, unknown> = {};

  for (const directory of directories) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      warnings.push(`Could not read theme directory ${directory}: ${(error as Error).message}`);
      continue;
    }
    const files: string[] = [];
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (path.extname(entry.name) !== '.json') continue;
      if (!entry.isFile()) {
        if (entry.isSymbolicLink()) {
          warnings.push(`Ignored symlink theme ${path.join(directory, entry.name)}`);
        }
        continue;
      }
      files.push(path.join(directory, entry.name));
    }
    for (const file of files) {
      const id = path.basename(file, '.json');
      try {
        records[id] = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
      } catch (error) {
        warnings.push(`Could not read theme ${file}: ${(error as Error).message}`);
      }
    }
  }

  const result = setCustomThemes(records);
  return { loaded: result.loaded, warnings: [...warnings, ...result.warnings] };
}
