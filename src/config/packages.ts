import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { checkProjectTrust } from './projectTrust.js';
import {
  packagesLockPath,
  packagesPath,
  projectPackagesPath,
} from '../util/paths.js';
import { UserError } from '../util/errors.js';
import { migrateVersioned, type VersionedFormat } from '../util/formatVersion.js';

export const PACKAGES_FORMAT: VersionedFormat = { name: 'packages config', current: 1 };
export const PACKAGE_LOCK_VERSION = 1;

export type PackageScope = 'user' | 'project';

export interface PackageDeclaration {
  source: string;
  enabled: boolean;
  scope: PackageScope;
  /** Canonical project path for project-scoped declarations. */
  project?: string;
}

export interface PackageDeclarationFile {
  packages: Array<{ source: string; enabled?: boolean }>;
}

export interface PackageManifestResources {
  skills: string[];
  commands: string[];
  runbooks: string[];
  themes: string[];
}

export interface PackageManifest {
  root: string;
  name: string;
  version: string;
  description?: string;
  resources: PackageManifestResources;
}

export interface PackageResources {
  skills: string[];
  commands: string[];
  runbooks: string[];
  themes: string[];
}

export interface InstalledPackage {
  source: string;
  scope: PackageScope;
  project?: string;
  name: string;
  version: string;
  description?: string;
  path: string;
  hash: string;
  installedAt: string;
}

export interface PackageLock {
  version: number;
  packages: Record<string, InstalledPackage>;
}

export interface LoadedPackage extends InstalledPackage {
  root: string;
  resources: PackageResources;
}

export interface LoadedPackages {
  packages: LoadedPackage[];
  warnings: string[];
  declarations: PackageDeclaration[];
  files: { user: string; project: string; projectTrust?: 'trusted' | 'untrusted' | 'changed' };
}

const declarationSchema = z
  .object({
    source: z.string().min(1).max(4_096),
    enabled: z.boolean().optional(),
  })
  .strict();

const packagesFileSchema = z
  .object({
    packages: z
      .array(z.union([z.string().min(1).max(4_096), declarationSchema]))
      .default([]),
  })
  .strict();

const resourcePaths = z.array(z.string().min(1).max(4_096)).optional();

const manifestSchema = z.object({
  name: z.string().min(1).max(256).optional(),
  version: z.string().min(1).max(128).optional(),
  description: z.string().max(4_096).optional(),
  opsh: z
    .object({
      skills: resourcePaths,
      commands: resourcePaths,
      runbooks: resourcePaths,
      themes: resourcePaths,
    })
    .strict()
    .optional(),
});

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

export interface PackageSourceDescription {
  kind: 'local' | 'npm' | 'git';
  value: string;
  /** Git ref, when `@ref` was appended to a git source. */
  ref?: string;
}

/** Parse a declaration source into local, npm, or git form. */
/** Git and npm read a leading `-` as an option, never as a repository, ref, or spec. */
function rejectOptionLike(raw: string, ...parts: string[]): void {
  if (parts.some((part) => part.startsWith('-'))) {
    throw new UserError(`git package source "${raw}" must not have a repository or ref starting with "-"`);
  }
}

export function parsePackageSource(raw: string): PackageSourceDescription {
  const source = raw.trim();
  if (!source) throw new UserError('package source must not be empty');
  if (source.startsWith('npm:')) {
    const specifier = source.slice('npm:'.length).trim();
    if (!specifier) throw new UserError('npm package source requires a package name or spec');
    if (specifier.startsWith('-')) {
      throw new UserError(`npm package source "${raw}" must not start with "-"`);
    }
    return { kind: 'npm', value: specifier };
  }
  if (source.startsWith('git:')) {
    const rest = source.slice('git:'.length).trim();
    if (!rest) throw new UserError('git package source requires a repository');
    // An @ in URL userinfo or an scp-like `git@host:path` is part of the
    // repository, not a ref separator. Any later @ separates a ref, which may
    // itself contain slashes (`@feature/x`, `@refs/heads/main`).
    let searchStart = 0;
    const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.exec(rest);
    if (scheme) {
      const authorityStart = scheme[0].length;
      const pathStart = rest.indexOf('/', authorityStart);
      searchStart = pathStart < 0 ? rest.length : pathStart;
    } else if (/^[^/\\@:]+@[^/\\:]+:/.test(rest)) {
      searchStart = rest.indexOf('@') + 1;
    }
    const at = rest.lastIndexOf('@');
    if (at > 0 && at >= searchStart) {
      const repository = rest.slice(0, at).trim();
      const ref = rest.slice(at + 1).trim();
      if (!repository || !ref) throw new UserError(`invalid git package source "${raw}"`);
      rejectOptionLike(raw, repository, ref);
      return { kind: 'git', value: repository, ref };
    }
    rejectOptionLike(raw, rest);
    return { kind: 'git', value: rest };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(source)) {
    throw new UserError(
      `package source "${raw}" must be a local path, npm:<package>, or git:<repository>[@ref]`,
    );
  }
  return { kind: 'local', value: source };
}

export function packageSourceKind(source: string): PackageSourceDescription['kind'] {
  return parsePackageSource(source).kind;
}

/** Mask URL userinfo in a package source for display and JSON output. */
export function redactPackageSource(source: string): string {
  const trimmed = source.trim();
  const prefix = trimmed.startsWith('git:') ? 'git:' : '';
  const rest = prefix ? trimmed.slice(prefix.length) : trimmed;
  const match = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/.exec(rest);
  if (!match) return trimmed;
  const authority = match[2]!;
  const at = authority.lastIndexOf('@');
  if (at < 0) return trimmed;
  return `${prefix}${match[1]}[REDACTED]@${authority.slice(at + 1)}${match[3]}`;
}


/** Read and validate one packages.yaml file. */
export async function readPackagesFile(
  file: string,
  label = 'packages config',
): Promise<PackageDeclarationFile> {
  let raw: unknown;
  try {
    raw = YAML.parse(await fs.readFile(file, 'utf8')) ?? {};
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { packages: [] };
    throw new UserError(`opsh: could not read ${label} ${file}: ${(error as Error).message}`);
  }
  const migrated = migrateVersioned(raw, PACKAGES_FORMAT, file);
  if (!migrated || typeof migrated !== 'object' || Array.isArray(migrated)) {
    throw new UserError(`opsh: invalid ${label} ${file}: expected an object`);
  }
  const parsed = packagesFileSchema.safeParse(migrated);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new UserError(
      `opsh: invalid ${label} ${file}${at}: ${issue?.message ?? 'invalid document'}`,
    );
  }
  return {
    packages: parsed.data.packages.map((entry) =>
      typeof entry === 'string'
        ? { source: entry }
        : {
            source: entry.source,
            ...(entry.enabled !== undefined ? { enabled: entry.enabled } : {}),
          },
    ),
  };
}

/** Load user package declarations and trusted project declarations. */
export async function loadPackageDeclarations(options: {
  cwd?: string;
  userConfigDir?: string;
} = {}): Promise<{
  declarations: PackageDeclaration[];
  warnings: string[];
  failedScopes: { user: boolean; project: boolean };
  files: { user: string; project: string; projectTrust?: 'trusted' | 'untrusted' | 'changed' };
}> {
  const cwd = options.cwd ?? process.cwd();
  const userFile = options.userConfigDir
    ? path.join(options.userConfigDir, 'packages.yaml')
    : packagesPath();
  const projectFile = projectPackagesPath(cwd);
  const warnings: string[] = [];
  const declarations: PackageDeclaration[] = [];
  const failedScopes = { user: false, project: false };
  const seen = new Set<string>();
  const add = (entry: PackageDeclaration): void => {
    const key = `${entry.scope}\0${entry.project ?? ''}\0${entry.source}`;
    if (seen.has(key)) {
      warnings.push(`packages: ignored duplicate declaration "${redactPackageSource(entry.source)}" (${entry.scope})`);
      return;
    }
    seen.add(key);
    declarations.push(entry);
  };

  try {
    const user = await readPackagesFile(userFile);
    for (const entry of user.packages) {
      add({ source: entry.source, enabled: entry.enabled !== false, scope: 'user' });
    }
  } catch (error) {
    failedScopes.user = true;
    warnings.push((error as Error).message);
  }

  let projectTrust: LoadedPackages['files']['projectTrust'];
  if (await fileExists(projectFile)) {
    const trust = await checkProjectTrust(cwd);
    projectTrust = trust.state;
    if (trust.state === 'untrusted') {
      warnings.push(
        `${projectFile}: project packages are untrusted and were not loaded. Run "opsh trust ${cwd}" to allow them.`,
      );
    } else if (trust.state === 'changed') {
      warnings.push(
        `${projectFile}: project packages changed since they were trusted and were not loaded. Run "opsh trust ${cwd}" to review and trust them again.`,
      );
    } else {
      try {
        const project = await readPackagesFile(projectFile, 'project packages config');
        for (const entry of project.packages) {
          add({
            source: entry.source,
            enabled: entry.enabled !== false,
            scope: 'project',
            project: trust.project,
          });
        }
      } catch (error) {
        failedScopes.project = true;
        warnings.push((error as Error).message);
      }
    }
  }

  return {
    declarations,
    warnings,
    failedScopes,
    files: {
      user: userFile,
      project: projectFile,
      ...(projectTrust ? { projectTrust } : {}),
    },
  };
}

export function packageLockKey(scope: PackageScope, project: string | undefined, source: string): string {
  return JSON.stringify([scope, project ?? '', source]);
}

function isInstalledPackage(value: unknown): value is InstalledPackage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.source === 'string' &&
    (entry.scope === 'user' || entry.scope === 'project') &&
    (entry.project === undefined || typeof entry.project === 'string') &&
    typeof entry.name === 'string' &&
    typeof entry.version === 'string' &&
    (entry.description === undefined || typeof entry.description === 'string') &&
    typeof entry.path === 'string' &&
    typeof entry.hash === 'string' &&
    typeof entry.installedAt === 'string'
  );
}

export async function readPackageLock(): Promise<PackageLock> {
  const file = packagesLockPath();
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { version: PACKAGE_LOCK_VERSION, packages: {} };
    throw new UserError(`opsh: could not read package lock ${file}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new UserError(`opsh: invalid package lock ${file}: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UserError(`opsh: invalid package lock ${file}: expected an object`);
  }
  const lock = parsed as Record<string, unknown>;
  if (lock.version !== PACKAGE_LOCK_VERSION) {
    throw new UserError(`opsh: unsupported package lock version in ${file}`);
  }
  if (!lock.packages || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) {
    throw new UserError(`opsh: invalid package lock ${file}: expected a packages object`);
  }
  for (const [key, entry] of Object.entries(lock.packages as Record<string, unknown>)) {
    if (!isInstalledPackage(entry)) {
      throw new UserError(`opsh: invalid package lock ${file}: bad entry ${key}`);
    }
  }
  return { version: PACKAGE_LOCK_VERSION, packages: lock.packages as Record<string, InstalledPackage> };
}

export async function writePackageLock(lock: PackageLock): Promise<void> {
  const file = packagesLockPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const sorted: Record<string, InstalledPackage> = {};
  for (const key of Object.keys(lock.packages).sort()) sorted[key] = lock.packages[key]!;
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(
    tmp,
    `${JSON.stringify({ version: PACKAGE_LOCK_VERSION, packages: sorted }, null, 2)}\n`,
    { mode: 0o600 },
  );
  await fs.chmod(tmp, 0o600).catch(() => {});
  await fs.rename(tmp, file);
}

function normalizeManifestResourcePath(value: string, file: string): string {
  if (path.isAbsolute(value)) {
    throw new UserError(`${file}: package resource path "${value}" must be relative`);
  }
  const normalized = path.normalize(value);
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw new UserError(`${file}: package resource path "${value}" escapes the package root`);
  }
  return normalized;
}

/** Read one package.json manifest and its declared resource directories. */
export async function readPackageManifest(root: string): Promise<PackageManifest> {
  const file = path.join(root, 'package.json');
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    throw new UserError(`opsh: invalid package manifest ${file}: ${(error as Error).message}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new UserError(`opsh: invalid package manifest ${file}: must be a regular file`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    throw new UserError(`opsh: invalid package manifest ${file}: ${(error as Error).message}`);
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new UserError(
      `opsh: invalid package manifest ${file}${at}: ${issue?.message ?? 'invalid document'}`,
    );
  }
  const data = parsed.data;
  const resources: PackageManifestResources = { skills: [], commands: [], runbooks: [], themes: [] };
  if (data.opsh) {
    const keys = ['skills', 'commands', 'runbooks', 'themes'] as const;
    for (const key of keys) {
      resources[key] = (data.opsh[key] ?? []).map((entry) =>
        normalizeManifestResourcePath(entry, file),
      );
    }
  } else {
    for (const key of ['skills', 'commands', 'runbooks', 'themes'] as const) {
      try {
        const stat = await fs.lstat(path.join(root, key));
        if (stat.isDirectory() && !stat.isSymbolicLink()) resources[key] = [key];
      } catch {
        // Conventional resource directory is optional.
      }
    }
  }
  return {
    root,
    name: data.name ?? path.basename(root),
    version: data.version ?? '0.0.0',
    ...(data.description ? { description: data.description } : {}),
    resources,
  };
}

async function listTreeEntries(
  root: string,
  current = root,
  out: Array<{ relative: string; absolute: string }> = [],
): Promise<Array<{ relative: string; absolute: string }>> {
  const entries = await fs.readdir(current, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const absolute = path.join(current, entry.name);
    const relative = path.relative(root, absolute).split(path.sep).join('/');
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      await listTreeEntries(root, absolute, out);
    } else {
      out.push({ relative, absolute });
    }
  }
  return out;
}

/** Hash a package directory (path names, file contents, and symlink targets). */
export async function hashPackageDirectory(root: string): Promise<string> {
  const entries = await listTreeEntries(root);
  const hash = createHash('sha256');
  for (const entry of entries) {
    const stat = await fs.lstat(entry.absolute);
    hash.update(`F\0${entry.relative}\0`);
    if (stat.isSymbolicLink()) {
      hash.update(`L\0${await fs.readlink(entry.absolute)}\0`);
    } else if (stat.isFile()) {
      hash.update(await fs.readFile(entry.absolute));
      hash.update('\0');
    } else {
      hash.update('O\0');
    }
  }
  return hash.digest('hex');
}

async function resolveResourceDirs(
  manifest: PackageManifest,
  warnings: string[],
): Promise<PackageResources> {
  const resources: PackageResources = { skills: [], commands: [], runbooks: [], themes: [] };
  let realRoot: string;
  try {
    realRoot = await fs.realpath(manifest.root);
  } catch (error) {
    warnings.push(`packages: could not resolve package ${manifest.name}: ${(error as Error).message}`);
    return resources;
  }
  const keys = ['skills', 'commands', 'runbooks', 'themes'] as const;
  for (const key of keys) {
    for (const relative of manifest.resources[key]) {
      const candidate = path.resolve(realRoot, relative);
      if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) {
        warnings.push(`packages: ignored resource "${relative}" in ${manifest.name}: outside package root`);
        continue;
      }
      try {
        const stat = await fs.lstat(candidate);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          warnings.push(`packages: ignored ${key} resource "${relative}" in ${manifest.name}: not a directory`);
          continue;
        }
        const real = await fs.realpath(candidate);
        if (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`)) {
          warnings.push(`packages: ignored resource "${relative}" in ${manifest.name}: escapes package root`);
          continue;
        }
        resources[key].push(real);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          warnings.push(`packages: could not inspect ${key} resource "${relative}" in ${manifest.name}: ${(error as Error).message}`);
        }
      }
    }
  }
  return resources;
}

export interface PackageLoadOptions {
  cwd?: string;
  userConfigDir?: string;
}

/** Load verified installed packages and their resolved resource directories. */
export async function loadInstalledPackages(options: PackageLoadOptions = {}): Promise<LoadedPackages> {
  const cwd = options.cwd ?? process.cwd();
  const declared = await loadPackageDeclarations({
    cwd,
    ...(options.userConfigDir ? { userConfigDir: options.userConfigDir } : {}),
  });
  const warnings = [...declared.warnings];
  const packages: LoadedPackage[] = [];
  let lock: PackageLock;
  try {
    lock = await readPackageLock();
  } catch (error) {
    warnings.push((error as Error).message);
    lock = { version: PACKAGE_LOCK_VERSION, packages: {} };
  }
  for (const declaration of declared.declarations) {
    if (!declaration.enabled) continue;
    const key = packageLockKey(declaration.scope, declaration.project, declaration.source);
    const entry = lock.packages[key];
    if (!entry) {
      warnings.push(`packages: "${redactPackageSource(declaration.source)}" is not installed; run "opsh packages update"`);
      continue;
    }
    if (entry.source !== declaration.source || entry.scope !== declaration.scope) {
      warnings.push(`packages: stale lock entry for "${redactPackageSource(declaration.source)}"; run "opsh packages update"`);
      continue;
    }
    let hash: string;
    try {
      hash = await hashPackageDirectory(entry.path);
    } catch (error) {
      warnings.push(
        `packages: could not read package "${entry.name}" at ${entry.path}: ${(error as Error).message}`,
      );
      continue;
    }
    if (hash !== entry.hash) {
      warnings.push(
        `packages: package "${entry.name}" contents changed since install; run "opsh packages update"`,
      );
      continue;
    }
    let manifest: PackageManifest;
    try {
      manifest = await readPackageManifest(entry.path);
    } catch (error) {
      warnings.push((error as Error).message);
      continue;
    }
    const resources = await resolveResourceDirs(manifest, warnings);
    packages.push({
      ...entry,
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description ? { description: manifest.description } : {}),
      root: entry.path,
      resources,
    });
  }
  return { packages, warnings, declarations: declared.declarations, files: declared.files };
}
