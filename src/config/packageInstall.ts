import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import YAML from 'yaml';
import {
  PACKAGES_FORMAT,
  hashPackageDirectory,
  loadPackageDeclarations,
  packageLockKey,
  parsePackageSource,
  readPackageLock,
  readPackageManifest,
  readPackagesFile,
  writePackageLock,
  type InstalledPackage,
  type PackageLock,
  type PackageScope,
} from './packages.js';
import { canonicalProjectPath } from './projectTrust.js';
import { packagesDataDir, packagesPath, projectPackagesPath, expandHome } from '../util/paths.js';
import { UserError } from '../util/errors.js';

const execFileAsync = promisify(execFile);
const INSTALL_TIMEOUT_MS = 120_000;

export interface PackageCommandResult {
  installed: InstalledPackage;
  file: string;
}

export interface PackageUpdateResult {
  installed: InstalledPackage[];
  errors: Array<{ source: string; message: string }>;
  warnings: string[];
  files: { user: string; project: string };
}

function packagesConfigFile(scope: PackageScope, cwd: string): string {
  return scope === 'project' ? projectPackagesPath(cwd) : packagesPath();
}

async function readDocument(file: string): Promise<YAML.Document> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return YAML.parseDocument('version: 1\npackages: []\n');
    }
    throw new UserError(`opsh: could not read ${file}: ${(error as Error).message}`);
  }
  const doc = YAML.parseDocument(text);
  if (doc.errors.length > 0) {
    throw new UserError(`opsh: could not parse ${file}: ${doc.errors[0]!.message}`);
  }
  if (!YAML.isMap(doc.contents)) {
    throw new UserError(`opsh: invalid packages config ${file}: expected an object`);
  }
  const version = doc.get('version');
  if (version !== undefined && version !== PACKAGES_FORMAT.current) {
    throw new UserError(
      `opsh: ${file} is packages config version ${String(version)}, but this opsh writes version ${PACKAGES_FORMAT.current}.`,
    );
  }
  if (version === undefined) doc.set('version', PACKAGES_FORMAT.current);
  const list = doc.get('packages');
  if (list === undefined) {
    doc.set('packages', doc.createNode([]));
  } else if (!YAML.isSeq(list)) {
    throw new UserError(`opsh: invalid packages config ${file}: "packages" must be a list`);
  }
  return doc;
}

async function writeDocument(file: string, doc: YAML.Document): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmp, doc.toString(), { mode: 0o600 });
  await fs.chmod(tmp, 0o600).catch(() => {});
  await fs.rename(tmp, file);
}

function declarationSourceOf(node: unknown): string | undefined {
  if (typeof node === 'string') return node;
  if (YAML.isScalar(node) && typeof node.value === 'string') return node.value;
  if (YAML.isMap(node)) {
    const source = node.get('source');
    return typeof source === 'string' ? source : undefined;
  }
  if (node && typeof node === 'object' && !Array.isArray(node)) {
    const source = (node as { source?: unknown }).source;
    return typeof source === 'string' ? source : undefined;
  }
  return undefined;
}

async function hasDeclaration(file: string, source: string): Promise<boolean> {
  try {
    const doc = await readDocument(file);
    const list = doc.get('packages');
    if (!YAML.isSeq(list)) return false;
    return list.items.some((item) => declarationSourceOf(item) === source);
  } catch (error) {
    if ((error as UserError).message.includes('ENOENT')) return false;
    throw error;
  }
}

/** Add one declaration to user or project packages.yaml without disturbing comments. */
export async function writePackageDeclaration(
  source: string,
  options: { scope: PackageScope; cwd?: string; force?: boolean },
): Promise<string> {
  const cwd = options.cwd ?? process.cwd();
  parsePackageSource(source);
  const file = packagesConfigFile(options.scope, cwd);
  if ((await hasDeclaration(file, source)) && !options.force) {
    throw new UserError(`opsh: package "${source}" is already declared in ${file}. Use --force to replace it.`);
  }
  const doc = await readDocument(file);
  const list = doc.get('packages');
  if (!YAML.isSeq(list)) throw new UserError(`opsh: invalid packages config ${file}: "packages" must be a list`);
  const existing = list.items.findIndex((item) => declarationSourceOf(item) === source);
  const entry = doc.createNode({ source });
  if (existing >= 0) list.items[existing] = entry;
  else list.items.push(entry);
  await writeDocument(file, doc);
  return file;
}

/** Remove one declaration and return whether it was present. */
export async function removePackageDeclaration(
  source: string,
  options: { scope: PackageScope; cwd?: string },
): Promise<{ removed: boolean; file: string }> {
  const cwd = options.cwd ?? process.cwd();
  const file = packagesConfigFile(options.scope, cwd);
  let exists = true;
  try {
    await fs.access(file);
  } catch {
    exists = false;
  }
  if (!exists) return { removed: false, file };
  const doc = await readDocument(file);
  const list = doc.get('packages');
  if (!YAML.isSeq(list)) return { removed: false, file };
  const index = list.items.findIndex((item) => declarationSourceOf(item) === source);
  if (index < 0) return { removed: false, file };
  list.delete(index);
  await writeDocument(file, doc);
  return { removed: true, file };
}

function sanitizeCommandError(error: unknown, command: string): string {
  const failure = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  const detail =
    typeof failure.stderr === 'string' && failure.stderr.trim()
      ? failure.stderr.trim()
      : typeof failure.stdout === 'string' && failure.stdout.trim()
        ? failure.stdout.trim()
        : typeof failure.message === 'string'
          ? failure.message
          : String(error);
  const clipped = detail.length > 2_000 ? `${detail.slice(0, 2_000)}…` : detail;
  return `${command} failed: ${clipped}`;
}

async function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  try {
    await execFileAsync(command, args, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env },
      timeout: INSTALL_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    throw new UserError(`opsh: ${sanitizeCommandError(error, command)}`);
  }
}

function npmPackageName(specifier: string): string | undefined {
  if (specifier.startsWith('@')) {
    const slash = specifier.indexOf('/');
    if (slash < 0) return undefined;
    const at = specifier.indexOf('@', slash + 1);
    return at > slash ? specifier.slice(0, at) : specifier;
  }
  if (/^(?:file:|git\+|https?:|\.{0,2}\/)/.test(specifier)) return undefined;
  const at = specifier.indexOf('@');
  return at > 0 ? specifier.slice(0, at) : specifier;
}

async function findPackageRoot(nodeModules: string, specifier: string): Promise<string> {
  const expectedName = npmPackageName(specifier);
  if (expectedName) {
    const expected = path.join(nodeModules, ...expectedName.split('/'));
    try {
      const stat = await fs.lstat(path.join(expected, 'package.json'));
      if (stat.isFile()) return expected;
    } catch {
      // Fall back to scanning installed package directories.
    }
  }
  const candidates: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(nodeModules, { withFileTypes: true });
  } catch {
    throw new UserError(`opsh: npm did not install a package for "${specifier}"`);
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
    if (entry.name.startsWith('@')) {
      let scoped;
      try {
        scoped = await fs.readdir(path.join(nodeModules, entry.name), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const inner of scoped) {
        if (inner.isDirectory() || inner.isSymbolicLink()) {
          candidates.push(path.join(nodeModules, entry.name, inner.name));
        }
      }
    } else {
      candidates.push(path.join(nodeModules, entry.name));
    }
  }
  const valid: string[] = [];
  for (const candidate of candidates) {
    try {
      const stat = await fs.lstat(path.join(candidate, 'package.json'));
      if (stat.isFile()) valid.push(candidate);
    } catch {
      // Not a package root.
    }
  }
  if (valid.length === 1) return valid[0]!;
  for (const candidate of valid) {
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(candidate, 'package.json'), 'utf8')) as {
        opsh?: unknown;
      };
      if (parsed.opsh !== undefined) return candidate;
    } catch {
      // Ignore malformed dependency manifests.
    }
  }
  if (valid.length > 0) return valid[0]!;
  throw new UserError(`opsh: npm did not install a package for "${specifier}"`);
}

async function resolveGitRepository(repository: string, cwd: string): Promise<string> {
  if (/^(?:https?|ssh|git|file):\/\//.test(repository) || repository.startsWith('git@')) {
    return repository;
  }
  const local = path.resolve(cwd, expandHome(repository));
  try {
    await fs.access(local);
    return local;
  } catch {
    if (repository.startsWith('.') || path.isAbsolute(repository)) return local;
    return `https://${repository}`;
  }
}

async function cloneGit(repository: string, ref: string | undefined, destination: string, cwd: string): Promise<void> {
  const repo = await resolveGitRepository(repository, cwd);
  // GIT_TERMINAL_PROMPT=0 covers HTTP credential prompts; BatchMode covers
  // SSH passphrase and host-key prompts unless the operator supplied their own
  // GIT_SSH_COMMAND.
  const env = process.env.GIT_SSH_COMMAND ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };
  await fs.rm(destination, { recursive: true, force: true });
  if (!ref) {
    await run('git', ['clone', '--depth', '1', '--', repo, destination], { env });
    return;
  }
  try {
    await run('git', ['clone', '--depth', '1', '--branch', ref, '--', repo, destination], { env });
    return;
  } catch {
    await fs.rm(destination, { recursive: true, force: true });
  }
  await run('git', ['clone', '--no-checkout', '--', repo, destination], { env });
  // `ref` never starts with `-` (parsePackageSource); `--` here would make it a path.
  await run('git', ['checkout', ref], { cwd: destination });
}

async function copyPackageTree(source: string, destination: string): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.tmp-${randomBytes(4).toString('hex')}`;
  await fs.rm(temporary, { recursive: true, force: true });
  await fs.cp(source, temporary, {
    recursive: true,
    dereference: false,
    filter: (entry) => path.basename(entry) !== '.git',
  });
  try {
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { recursive: true, force: true });
    try {
      await fs.stat(destination);
    } catch {
      throw error;
    }
  }
}

function contentAddressedPath(hash: string): string {
  return path.join(packagesDataDir(), 'installed', hash.slice(0, 24));
}

async function stagePackage(
  source: string,
  options: { cwd: string; scope: PackageScope; project?: string },
): Promise<InstalledPackage> {
  const parsed = parsePackageSource(source);
  let manifestRoot: string;
  let persistentPath: string;
  let hash: string;
  const temporaryDirs: string[] = [];

  try {
    if (parsed.kind === 'local') {
      const candidate = path.resolve(options.cwd, expandHome(parsed.value));
      let root: string;
      try {
        root = await fs.realpath(candidate);
        const stat = await fs.stat(root);
        if (!stat.isDirectory()) throw new Error('not a directory');
      } catch (error) {
        throw new UserError(`opsh: local package "${source}" is not a readable directory: ${(error as Error).message}`);
      }
      const manifest = await readPackageManifest(root);
      hash = await hashPackageDirectory(root);
      return {
        source,
        scope: options.scope,
        ...(options.project ? { project: options.project } : {}),
        name: manifest.name,
        version: manifest.version,
        ...(manifest.description ? { description: manifest.description } : {}),
        path: root,
        hash,
        installedAt: new Date().toISOString(),
      };
    }

    await fs.mkdir(packagesDataDir(), { recursive: true, mode: 0o700 });
    const staging = await fs.mkdtemp(path.join(packagesDataDir(), 'tmp-'));
    temporaryDirs.push(staging);
    if (parsed.kind === 'npm') {
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      await run(
        npm,
        [
          'install',
          '--prefix',
          staging,
          '--ignore-scripts',
          '--no-package-lock',
          '--no-audit',
          '--no-fund',
          '--omit=dev',
          '--loglevel=error',
          '--',
          parsed.value,
        ],
        {
          cwd: options.cwd,
          env: {
            npm_config_ignore_scripts: 'true',
            npm_config_audit: 'false',
            npm_config_fund: 'false',
          },
        },
      );
      manifestRoot = await fs.realpath(
        await findPackageRoot(path.join(staging, 'node_modules'), parsed.value),
      );
    } else {
      const destination = path.join(staging, 'repo');
      await cloneGit(parsed.value, parsed.ref, destination, options.cwd);
      manifestRoot = await fs.realpath(destination);
    }
    const manifest = await readPackageManifest(manifestRoot);
    hash = await hashPackageDirectory(manifestRoot);
    persistentPath = contentAddressedPath(hash);
    try {
      await fs.stat(path.join(persistentPath, 'package.json'));
    } catch {
      await copyPackageTree(manifestRoot, persistentPath);
    }
    return {
      source,
      scope: options.scope,
      ...(options.project ? { project: options.project } : {}),
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description ? { description: manifest.description } : {}),
      path: persistentPath,
      hash,
      installedAt: new Date().toISOString(),
    };
  } finally {
    await Promise.all(temporaryDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  }
}

async function lockContext(options: { scope: PackageScope; cwd: string }): Promise<{
  keyProject?: string;
  project?: string;
}> {
  if (options.scope !== 'project') return {};
  const project = await canonicalProjectPath(options.cwd);
  return { keyProject: project, project };
}

/** Add one package: install it, write its declaration, and record it in the lock. */
export async function addPackage(
  source: string,
  options: { scope: PackageScope; cwd?: string; force?: boolean },
): Promise<PackageCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  parsePackageSource(source);
  const context = await lockContext({ scope: options.scope, cwd });
  const file = packagesConfigFile(options.scope, cwd);
  if ((await hasDeclaration(file, source)) && !options.force) {
    throw new UserError(`opsh: package "${source}" is already declared in ${file}. Use --force to replace it.`);
  }
  const installed = await stagePackage(source, {
    cwd,
    scope: options.scope,
    ...(context.project ? { project: context.project } : {}),
  });
  const declarationFile = await writePackageDeclaration(source, {
    scope: options.scope,
    cwd,
    ...(options.force ? { force: true } : {}),
  });
  const lock = await readPackageLock();
  lock.packages[packageLockKey(options.scope, context.keyProject, source)] = installed;
  await writePackageLock(lock);
  return { installed, file: declarationFile };
}

/** Re-install all enabled declared packages for the requested scopes. */
export async function updatePackages(options: {
  cwd?: string;
  scope?: PackageScope;
  sources?: readonly string[];
} = {}): Promise<PackageUpdateResult> {
  const cwd = options.cwd ?? process.cwd();
  const declared = await loadPackageDeclarations({ cwd });
  const warnings = [...declared.warnings];
  const installed: InstalledPackage[] = [];
  const errors: Array<{ source: string; message: string }> = [];
  let lock: PackageLock;
  try {
    lock = await readPackageLock();
  } catch (error) {
    warnings.push((error as Error).message);
    lock = { version: 1, packages: {} };
  }
  const project = await canonicalProjectPath(cwd).catch(() => undefined);
  const selected = declared.declarations.filter(
    (entry) =>
      (options.scope === undefined || entry.scope === options.scope) &&
      (options.sources === undefined || options.sources.includes(entry.source)),
  );
  for (const declaration of selected) {
    if (!declaration.enabled) continue;
    try {
      const result = await stagePackage(declaration.source, {
        cwd,
        scope: declaration.scope,
        ...(declaration.scope === 'project' && (declaration.project ?? project)
          ? { project: declaration.project ?? project }
          : {}),
      });
      lock.packages[packageLockKey(declaration.scope, declaration.project, declaration.source)] = result;
      installed.push(result);
    } catch (error) {
      errors.push({ source: declaration.source, message: (error as Error).message });
    }
  }
  // Prune lock entries for declarations that are no longer present in the
  // selected scope, or that are disabled. Never prune project entries while the
  // project package file was skipped as untrusted.
  const activeKeys = new Set(
    declared.declarations
      .filter((entry) => entry.enabled)
      .map((entry) => packageLockKey(entry.scope, entry.project, entry.source)),
  );
  const projectTrusted = declared.files.projectTrust === 'trusted';
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (options.scope && entry.scope !== options.scope) continue;
    if (options.sources && !options.sources.includes(entry.source)) continue;
    if (entry.scope === 'user' && declared.failedScopes.user) continue;
    if (entry.scope === 'project' && (!projectTrusted || declared.failedScopes.project)) continue;
    if (!activeKeys.has(key)) {
      delete lock.packages[key];
      await removeContentAddressedIfUnused(lock, entry.path);
    }
  }
  await writePackageLock(lock);
  return { installed, errors, warnings, files: declared.files };
}

async function removeContentAddressedIfUnused(lock: PackageLock, target: string): Promise<void> {
  const installedRoot = path.join(packagesDataDir(), 'installed');
  if (!target.startsWith(`${installedRoot}${path.sep}`)) return;
  if (Object.values(lock.packages).some((entry) => entry.path === target)) return;
  await fs.rm(target, { recursive: true, force: true }).catch(() => {});
}

/** Remove one declaration and its lock entry. */
export async function removePackage(
  source: string,
  options: { scope: PackageScope; cwd?: string },
): Promise<{ removed: boolean; file: string }> {
  const cwd = options.cwd ?? process.cwd();
  const context = await lockContext({ scope: options.scope, cwd });
  const removed = await removePackageDeclaration(source, options);
  if (!removed.removed) return removed;
  const lock = await readPackageLock();
  const key = packageLockKey(options.scope, context.keyProject, source);
  const entry = lock.packages[key];
  if (entry) {
    delete lock.packages[key];
    await removeContentAddressedIfUnused(lock, entry.path);
    await writePackageLock(lock);
  }
  return removed;
}

/** Resolve a package name or source to a declaration in the requested scope. */
export async function resolvePackageReference(
  reference: string,
  options: { scope: PackageScope; cwd?: string },
): Promise<string | undefined> {
  const cwd = options.cwd ?? process.cwd();
  const file = packagesConfigFile(options.scope, cwd);
  try {
    const document = await readPackagesFile(file, 'packages config');
    if (document.packages.some((entry) => entry.source === reference)) return reference;
  } catch {
    // Fall through to the lock/name lookup.
  }
  const context = await lockContext({ scope: options.scope, cwd });
  try {
    const lock = await readPackageLock();
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (entry.scope !== options.scope) continue;
      if (options.scope === 'project' && entry.project !== context.keyProject) continue;
      if (entry.name === reference) {
        if (key === packageLockKey(options.scope, context.keyProject, entry.source)) return entry.source;
      }
    }
  } catch {
    // No lock means there is nothing more to resolve.
  }
  return undefined;
}

