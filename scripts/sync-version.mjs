#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;

if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`sync-version: invalid package.json version "${version}"`);
  process.exit(1);
}

const file = path.join(root, 'src', 'config', 'defaults.ts');
const source = await readFile(file, 'utf8');
const next = source.replace(/export const OPSH_VERSION = '[^']*';/, `export const OPSH_VERSION = '${version}';`);

if (next === source && !source.includes(`export const OPSH_VERSION = '${version}';`)) {
  console.error('sync-version: could not find the OPSH_VERSION declaration');
  process.exit(1);
}

await writeFile(file, next);
console.log(`sync-version: OPSH_VERSION = ${version}`);
