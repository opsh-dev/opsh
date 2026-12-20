import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

interface PackageJson {
  main?: string;
  types?: string;
  bin?: Record<string, string>;
  exports?: Record<string, string | Record<string, string>>;
}

async function readPackage(): Promise<PackageJson> {
  return JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')) as PackageJson;
}

/** Every file path a consumer can reach through `main`, `types`, or `exports`. */
function importTargets(pkg: PackageJson): string[] {
  const targets: string[] = [];
  if (pkg.main) targets.push(pkg.main);
  if (pkg.types) targets.push(pkg.types);
  for (const value of Object.values(pkg.exports ?? {})) {
    if (typeof value === 'string') targets.push(value);
    else targets.push(...Object.values(value));
  }
  return targets;
}

/** Source file a `dist/` path is compiled from. */
function sourceFor(target: string): string | undefined {
  const match = /^\.\/dist\/(.+)\.(?:d\.ts|js)$/.exec(target);
  return match ? path.join(ROOT, 'src', `${match[1]}.ts`) : undefined;
}

describe('package entry points', () => {
  it('never resolves an import to the CLI executable, which runs on load', async () => {
    const pkg = await readPackage();
    const cli = new Set(Object.values(pkg.bin ?? {}));
    for (const target of importTargets(pkg)) {
      expect(cli.has(target), `${target} is the CLI entry`).toBe(false);
      expect(target).not.toMatch(/^\.\/dist\/cli\.(?:js|d\.ts)$/);
    }
  });

  it('exports the typed client from the root and ./client', async () => {
    const pkg = await readPackage();
    expect(pkg.exports?.['.']).toEqual(pkg.exports?.['./client']);
    expect(pkg.exports?.['./client']).toEqual({
      types: './dist/client/public.d.ts',
      default: './dist/client/public.js',
    });
  });

  it('points every compiled entry at an existing source module', async () => {
    const pkg = await readPackage();
    for (const target of importTargets(pkg)) {
      const source = sourceFor(target);
      if (!source) continue;
      await expect(fs.access(source)).resolves.toBeUndefined();
    }
  });
});
