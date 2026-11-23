import fs from 'node:fs/promises';
import path from 'node:path';
import { configDir } from '../../config/paths.js';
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
  const directories = options.directories ?? themeDirectories(options.cwd);
  const records: Record<string, unknown> = {};
  const warnings: string[] = [];

  for (const directory of directories) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      warnings.push(`Could not read theme directory ${directory}: ${(error as Error).message}`);
      continue;
    }
    const files = entries
      .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && path.extname(entry.name) === '.json')
      .map((entry) => path.join(directory, entry.name))
      .sort();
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
