import process from 'node:process';
import {
  hashPackageDirectory,
  loadInstalledPackages,
  loadPackageDeclarations,
  packageLockKey,
  readPackageLock,
  redactPackageSource,
  type LoadedPackage,
  type PackageScope,
} from '../../config/packages.js';
import {
  addPackage,
  removePackage,
  resolvePackageReference,
  updatePackages,
} from '../../config/packageInstall.js';
import { checkProjectTrust } from '../../config/projectTrust.js';
import { fail } from '../../startup.js';
import { parseArgs } from '../args.js';

function projectTrustReminder(cwd: string): void {
  process.stdout.write(
    `opsh: project packages changed; run "opsh trust ${cwd}" before using them.\n`,
  );
}

async function cmdPackagesList(args: string[]): Promise<void> {
  if (args.some((arg) => arg !== '--json')) fail('opsh: usage: opsh packages list [--json]');
  const json = args.includes('--json');
  const cwd = process.cwd();
  const declared = await loadPackageDeclarations({ cwd });
  const warnings = [...declared.warnings];
  let lock;
  try {
    lock = await readPackageLock();
  } catch (error) {
    warnings.push((error as Error).message);
    lock = { version: 1, packages: {} };
  }
  const loaded = await loadInstalledPackages({ cwd });
  const loadedByKey = new Map<string, LoadedPackage>();
  for (const pkg of loaded.packages) {
    loadedByKey.set(packageLockKey(pkg.scope, pkg.project, pkg.source), pkg);
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const declaration of declared.declarations) {
    const key = packageLockKey(declaration.scope, declaration.project, declaration.source);
    const entry = lock.packages[key];
    let state = declaration.enabled ? 'missing' : 'disabled';
    let error: string | undefined;
    if (declaration.enabled && entry) {
      try {
        const hash = await hashPackageDirectory(entry.path);
        state = hash === entry.hash ? 'installed' : 'changed';
        if (state === 'changed') error = 'contents changed since install; run "opsh packages update"';
      } catch (caught) {
        state = 'error';
        error = (caught as Error).message;
      }
    }
    const packageInfo = loadedByKey.get(key);
    rows.push({
      source: redactPackageSource(declaration.source),
      scope: declaration.scope,
      enabled: declaration.enabled,
      state,
      ...(entry
        ? { name: entry.name, version: entry.version, path: entry.path }
        : {}),
      ...(packageInfo
        ? {
            resources: {
              skills: packageInfo.resources.skills.length,
              commands: packageInfo.resources.commands.length,
              runbooks: packageInfo.resources.runbooks.length,
              themes: packageInfo.resources.themes.length,
            },
          }
        : {}),
      ...(error ? { error } : {}),
    });
  }
  if (json) {
    process.stdout.write(`${JSON.stringify({ packages: rows, warnings }, null, 2)}\n`);
    for (const warning of warnings) process.stderr.write(`opsh: package warning: ${warning}\n`);
  } else {
    for (const warning of warnings) process.stderr.write(`opsh: package warning: ${warning}\n`);
    if (rows.length === 0) {
      process.stdout.write(
        `opsh: no packages configured in ${declared.files.user}${declared.files.project ? ` or ${declared.files.project}` : ''}.\n`,
      );
    } else {
      for (const row of rows) {
        const name = typeof row.name === 'string' ? row.name : '(not installed)';
        const version = typeof row.version === 'string' ? row.version : '-';
        process.stdout.write(
          `  ${String(row.scope).padEnd(7)} ${String(row.state).padEnd(9)} ${name.padEnd(20)} ${version.padEnd(10)} ${String(row.source)}\n`,
        );
        if (typeof row.error === 'string') process.stdout.write(`      error: ${row.error}\n`);
      }
    }
  }
  if (rows.some((row) => row.state === 'missing' || row.state === 'changed' || row.state === 'error')) {
    process.exitCode = 1;
  }
}

async function cmdPackagesAdd(args: string[]): Promise<void> {
  const { flags, positional } = parseArgs(args);
  const source = positional[0];
  if (!source || positional.length > 1) {
    fail('opsh: usage: opsh packages add <source> [--project] [--force]');
  }
  const allowed = new Set(['project', 'force']);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) fail(`opsh: unknown option --${key} for packages add`);
  }
  const scope: PackageScope = flags.has('project') ? 'project' : 'user';
  const cwd = process.cwd();
  const result = await addPackage(source, {
    scope,
    cwd,
    ...(flags.has('force') ? { force: true } : {}),
  });
  process.stdout.write(
    `opsh: added package "${result.installed.name}@${result.installed.version}" (${redactPackageSource(result.installed.source)}) to ${result.file}\n`,
  );
  if (scope === 'project') {
    const trust = await checkProjectTrust(cwd);
    if (trust.state !== 'trusted') {
      process.stdout.write(
        `opsh: project packages are not trusted (${trust.state}); run "opsh trust ${cwd}" before using them.\n`,
      );
    }
  }
}

async function cmdPackagesUpdate(args: string[]): Promise<void> {
  const { flags, positional } = parseArgs(args);
  const allowed = new Set(['project']);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) fail(`opsh: unknown option --${key} for packages update`);
  }
  const scope: PackageScope | undefined = flags.has('project') ? 'project' : undefined;
  const cwd = process.cwd();
  const result = await updatePackages({
    cwd,
    ...(scope ? { scope } : {}),
    ...(positional.length > 0 ? { sources: positional } : {}),
  });
  for (const warning of result.warnings) process.stderr.write(`opsh: package warning: ${warning}\n`);
  for (const pkg of result.installed) {
    process.stdout.write(
      `opsh: updated package "${pkg.name}@${pkg.version}" (${redactPackageSource(pkg.source)}, ${pkg.hash.slice(0, 12)})\n`,
    );
  }
  for (const error of result.errors) {
    process.stderr.write(`opsh: ${redactPackageSource(error.source)}: ${error.message}\n`);
  }
  if (result.installed.length === 0 && result.errors.length === 0) {
    process.stdout.write('opsh: no packages to update.\n');
  }
  if (result.errors.length > 0) process.exitCode = 1;
}

async function cmdPackagesRemove(args: string[]): Promise<void> {
  const { flags, positional } = parseArgs(args);
  const reference = positional[0];
  if (!reference || positional.length > 1) {
    fail('opsh: usage: opsh packages remove <source|name> [--project]');
  }
  const allowed = new Set(['project']);
  for (const key of flags.keys()) {
    if (!allowed.has(key)) fail(`opsh: unknown option --${key} for packages remove`);
  }
  const scope: PackageScope = flags.has('project') ? 'project' : 'user';
  const cwd = process.cwd();
  const source = await resolvePackageReference(reference, { scope, cwd });
  if (!source) {
    fail(`opsh: package "${reference}" was not found in ${scope} packages.`);
  }
  const result = await removePackage(source, { scope, cwd });
  if (!result.removed) fail(`opsh: package "${source}" was not found in ${result.file}.`);
  process.stdout.write(`opsh: removed package "${redactPackageSource(source)}" from ${result.file}\n`);
  if (scope === 'project') projectTrustReminder(cwd);
}

export async function cmdPackages(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'list':
    case undefined:
      return cmdPackagesList(rest);
    case 'add':
    case 'install':
      return cmdPackagesAdd(rest);
    case 'update':
      return cmdPackagesUpdate(rest);
    case 'remove':
    case 'rm':
      return cmdPackagesRemove(rest);
    default:
      fail(`opsh: unknown packages subcommand "${sub}". See "opsh --help".`);
  }
}
