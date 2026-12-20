import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPackage,
  removePackage,
  resolvePackageReference,
  updatePackages,
} from '../../../src/config/packageInstall.js';
import { loadInstalledPackages, readPackageLock } from '../../../src/config/packages.js';
import { packagesPath } from '../../../src/util/paths.js';

const execFileAsync = promisify(execFile);

async function makePackage(
  root: string,
  name: string,
  markers: { command?: string } = {},
): Promise<void> {
  await fs.mkdir(path.join(root, 'commands'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', opsh: { commands: ['commands'] } }),
  );
  await fs.writeFile(
    path.join(root, 'commands', `${name}.md`),
    `---\ndescription: ${name}\n---\n\n${markers.command ?? 'Body.'}\n`,
  );
}

describe('package installation and updates', () => {
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-package-install-'));
    project = path.join(root, 'project');
    await fs.mkdir(project, { recursive: true });
    vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'config'));
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('adds, updates, and removes a local package while preserving comments', async () => {
    const pkg = path.join(root, 'pkg');
    await makePackage(pkg, 'local-pkg');
    await fs.mkdir(path.dirname(packagesPath()), { recursive: true });
    await fs.writeFile(packagesPath(), '# keep me\nversion: 1\npackages: []\n');

    const added = await addPackage('./pkg', { scope: 'user', cwd: root });
    expect(added.installed).toMatchObject({
      name: 'local-pkg',
      version: '1.0.0',
      scope: 'user',
      path: await fs.realpath(pkg),
    });
    expect(await fs.readFile(packagesPath(), 'utf8')).toContain('# keep me');

    const loaded = await loadInstalledPackages({ cwd: project });
    expect(loaded.packages.map((entry) => entry.name)).toEqual(['local-pkg']);

    await makePackage(pkg, 'local-pkg', { command: 'Updated body.' });
    const stale = await loadInstalledPackages({ cwd: project });
    expect(stale.packages).toEqual([]);
    expect(stale.warnings.join('\n')).toContain('contents changed');

    const updated = await updatePackages({ cwd: root });
    expect(updated.errors).toEqual([]);
    expect(updated.installed[0]?.hash).not.toBe(added.installed.hash);
    expect((await loadInstalledPackages({ cwd: project })).packages).toHaveLength(1);

    expect(await resolvePackageReference('local-pkg', { scope: 'user', cwd: root })).toBe('./pkg');
    const removed = await removePackage('./pkg', { scope: 'user', cwd: project });
    expect(removed.removed).toBe(true);
    expect(await fs.readFile(packagesPath(), 'utf8')).toContain('# keep me');
    expect(await readPackageLock()).toMatchObject({ packages: {} });
  });

  it('does not prune the lock when packages.yaml cannot be parsed', async () => {
    const pkg = path.join(root, 'pkg');
    await makePackage(pkg, 'local-pkg');
    await addPackage('./pkg', { scope: 'user', cwd: root });
    const before = await readPackageLock();
    await fs.writeFile(packagesPath(), 'packages: [unterminated\n');
    const result = await updatePackages({ cwd: root });
    expect(result.warnings.join('\n')).toContain('could not read');
    expect(result.errors).toEqual([]);
    const after = await readPackageLock();
    expect(Object.keys(after.packages)).toEqual(Object.keys(before.packages));
    expect(after.packages).toEqual(before.packages);
  });

  it('requires --force to replace an existing declaration', async () => {
    const pkg = path.join(root, 'pkg');
    await makePackage(pkg, 'local-pkg');
    await addPackage('./pkg', { scope: 'user', cwd: root });
    await expect(addPackage('./pkg', { scope: 'user', cwd: root })).rejects.toThrow('--force');
    await expect(addPackage('./pkg', { scope: 'user', cwd: root, force: true })).resolves.toBeTruthy();
  });

  it('installs a git package at a tag into content-addressed storage', async () => {
    const repo = path.join(root, 'repo');
    await makePackage(repo, 'git-pkg');
    await execFileAsync('git', ['init'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.email', 'test@example.test'], { cwd: repo });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    await execFileAsync('git', ['add', '.'], { cwd: repo });
    await execFileAsync('git', ['commit', '-m', 'v1'], { cwd: repo });
    await execFileAsync('git', ['tag', 'v1'], { cwd: repo });

    const result = await addPackage(`git:${repo}@v1`, { scope: 'user', cwd: root });
    expect(result.installed).toMatchObject({ name: 'git-pkg', version: '1.0.0', scope: 'user' });
    expect(result.installed.path).toContain(path.join('packages', 'installed'));
    expect(await fs.stat(path.join(result.installed.path, 'commands', 'git-pkg.md'))).toBeTruthy();
    await expect(fs.stat(path.join(result.installed.path, '.git'))).rejects.toThrow();
    expect((await loadInstalledPackages({ cwd: project })).packages[0]?.name).toBe('git-pkg');
  }, 30_000);

  it('installs an npm package from a local file spec without running scripts', async () => {
    const pkg = path.join(root, 'npm-src');
    await makePackage(pkg, 'npm-local-pkg');
    const result = await addPackage(`npm:file:${pkg}`, { scope: 'user', cwd: root });
    expect(result.installed).toMatchObject({ name: 'npm-local-pkg', version: '1.0.0' });
    expect((await loadInstalledPackages({ cwd: project })).packages[0]?.name).toBe('npm-local-pkg');
  }, 60_000);
});
