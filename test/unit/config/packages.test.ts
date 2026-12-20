import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadInstalledPackages,
  packageLockKey,
  parsePackageSource,
  redactPackageSource,
  readPackageManifest,
  hashPackageDirectory,
  writePackageLock,
  type PackageLock,
} from '../../../src/config/packages.js';
import { trustProject } from '../../../src/config/projectTrust.js';
import { packagesLockPath, packagesPath, projectPackagesPath } from '../../../src/util/paths.js';

async function writePackage(root: string, manifest: Record<string, unknown>, files: Record<string, string>): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(manifest, null, 2));
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
}

async function installLocal(
  root: string,
  declaration: { source: string; scope: 'user' | 'project'; project?: string; enabled?: boolean },
): Promise<void> {
  const manifest = await readPackageManifest(root);
  const lock: PackageLock = {
    version: 1,
    packages: {},
  };
  try {
    const existing = JSON.parse(await fs.readFile(packagesLockPath(), 'utf8')) as PackageLock;
    Object.assign(lock.packages, existing.packages);
  } catch {
    // No lock yet.
  }
  lock.packages[packageLockKey(declaration.scope, declaration.project, declaration.source)] = {
    source: declaration.source,
    scope: declaration.scope,
    ...(declaration.project ? { project: declaration.project } : {}),
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description ? { description: manifest.description } : {}),
    path: root,
    hash: await hashPackageDirectory(root),
    installedAt: new Date().toISOString(),
  };
  await writePackageLock(lock);
}

describe('package configuration and manifests', () => {
  let root: string;
  let configHome: string;
  let project: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-packages-config-'));
    configHome = path.join(root, 'config');
    project = path.join(root, 'project');
    await fs.mkdir(path.join(configHome, 'opsh'), { recursive: true });
    await fs.mkdir(project, { recursive: true });
    vi.stubEnv('XDG_CONFIG_HOME', configHome);
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('parses package sources', () => {
    expect(parsePackageSource('./local')).toEqual({ kind: 'local', value: './local' });
    expect(parsePackageSource('npm:@example/pkg@1.0.0')).toEqual({
      kind: 'npm',
      value: '@example/pkg@1.0.0',
    });
    expect(parsePackageSource('git:github.com/example/pkg@v1')).toEqual({
      kind: 'git',
      value: 'github.com/example/pkg',
      ref: 'v1',
    });
    expect(parsePackageSource('git:github.com/example/pkg@feature/x')).toEqual({
      kind: 'git',
      value: 'github.com/example/pkg',
      ref: 'feature/x',
    });
    expect(parsePackageSource('git:https://example.test/pkg@refs/heads/main')).toEqual({
      kind: 'git',
      value: 'https://example.test/pkg',
      ref: 'refs/heads/main',
    });
    expect(parsePackageSource('git:git@github.com:example/pkg@feature/x')).toEqual({
      kind: 'git',
      value: 'git@github.com:example/pkg',
      ref: 'feature/x',
    });
    expect(parsePackageSource('git:git@github.com:example/pkg')).toEqual({
      kind: 'git',
      value: 'git@github.com:example/pkg',
    });
    expect(parsePackageSource('git:https://user@example.test/pkg')).toEqual({
      kind: 'git',
      value: 'https://user@example.test/pkg',
    });
    expect(() => parsePackageSource('https://example.test/pkg')).toThrow('git:<repository>');
  });

  it('redacts URL credentials from package sources for display', () => {
    expect(redactPackageSource('git:https://user:token@example.test/pkg@v1')).toBe(
      'git:https://[REDACTED]@example.test/pkg@v1',
    );
    expect(redactPackageSource('git:https://example.test/pkg')).toBe('git:https://example.test/pkg');
    expect(redactPackageSource('./local/pkg')).toBe('./local/pkg');
  });

  it('rejects package sources npm or git would read as options', () => {
    expect(() => parsePackageSource('npm:--registry=http://evil.test')).toThrow('must not start with "-"');
    expect(() => parsePackageSource('npm: -g')).toThrow('must not start with "-"');
    expect(() => parsePackageSource('git:--upload-pack=touch /tmp/x')).toThrow('starting with "-"');
    expect(() => parsePackageSource('git:github.com/example/pkg@--orphan')).toThrow('starting with "-"');
    expect(parsePackageSource('npm:@example/pkg-name@1.0.0-rc.1')).toEqual({
      kind: 'npm',
      value: '@example/pkg-name@1.0.0-rc.1',
    });
  });

  it('loads a local package manifest and resolves resource directories', async () => {
    const pkg = path.join(root, 'pkg');
    await writePackage(
      pkg,
      {
        name: 'nginx-tools',
        version: '1.2.0',
        description: 'Nginx helpers',
        opsh: { skills: ['skills'], commands: ['commands'], runbooks: ['runbooks'], themes: ['themes'] },
      },
      {
        'skills/check/SKILL.md': '---\ndescription: Check nginx\n---\n\nRun it.\n',
        'commands/review.md': 'Review.\n',
        'runbooks/reload.yaml': 'steps:\n  - name: check\n    command: nginx -t\n',
        'themes/custom.json': '{}',
      },
    );
    await fs.writeFile(packagesPath(), 'version: 1\npackages:\n  - source: ./pkg\n');
    await installLocal(pkg, { source: './pkg', scope: 'user' });
    const loaded = await loadInstalledPackages({ cwd: project });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.packages).toHaveLength(1);
    expect(loaded.packages[0]).toMatchObject({
      name: 'nginx-tools',
      version: '1.2.0',
      scope: 'user',
    });
    expect(loaded.packages[0]?.resources.skills).toEqual([await fs.realpath(path.join(pkg, 'skills'))]);
    expect(loaded.packages[0]?.resources.themes).toHaveLength(1);
  });

  it('discovers conventional resource directories when opsh manifest is absent', async () => {
    const pkg = path.join(root, 'conventional');
    await writePackage(pkg, { name: 'conventional', version: '0.1.0' }, {
      'commands/hello.md': 'Say hello.\n',
    });
    const manifest = await readPackageManifest(pkg);
    expect(manifest.resources).toEqual({
      skills: [],
      commands: ['commands'],
      runbooks: [],
      themes: [],
    });
  });

  it('rejects manifest paths that escape the package root', async () => {
    const pkg = path.join(root, 'escape');
    await writePackage(pkg, { name: 'escape', opsh: { skills: ['../outside'] } }, {});
    await expect(readPackageManifest(pkg)).rejects.toThrow('escapes');
    await writePackage(pkg, { name: 'absolute', opsh: { commands: ['/etc'] } }, {});
    await expect(readPackageManifest(pkg)).rejects.toThrow('relative');
  });

  it('rejects a symlinked package.json manifest', async () => {
    const pkg = path.join(root, 'symlink-manifest');
    await fs.mkdir(pkg, { recursive: true });
    const outside = path.join(root, 'outside.json');
    await fs.writeFile(outside, JSON.stringify({ name: 'outside', version: '1.0.0' }));
    await fs.symlink(outside, path.join(pkg, 'package.json'));
    await expect(readPackageManifest(pkg)).rejects.toThrow('must be a regular file');
  });

  it('warns and skips packages that are not installed or changed', async () => {
    const pkg = path.join(root, 'changed');
    await writePackage(pkg, { name: 'changed', opsh: { commands: ['commands'] } }, {
      'commands/a.md': 'A.\n',
    });
    await fs.writeFile(packagesPath(), 'version: 1\npackages:\n  - source: ./changed\n  - source: ./missing\n');
    const missing = await loadInstalledPackages({ cwd: project });
    expect(missing.packages).toEqual([]);
    expect(missing.warnings.join('\n')).toContain('is not installed');

    await installLocal(pkg, { source: './changed', scope: 'user' });
    await fs.writeFile(path.join(pkg, 'commands', 'a.md'), 'Changed.\n');
    const changed = await loadInstalledPackages({ cwd: project });
    expect(changed.packages).toEqual([]);
    expect(changed.warnings.join('\n')).toContain('contents changed');
  });

  it('requires project trust and honor disabled declarations', async () => {
    const pkg = path.join(root, 'project-pkg');
    await writePackage(pkg, { name: 'project-pkg', opsh: { commands: ['commands'] } }, {
      'commands/project.md': 'Project.\n',
    });
    const projectCanonical = await fs.realpath(project);
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    await fs.writeFile(
      projectPackagesPath(project),
      `version: 1\npackages:\n  - source: ${JSON.stringify(projectCanonical + '/missing')}\n`,
    );
    await installLocal(pkg, { source: `${projectCanonical}/missing`, scope: 'project', project: projectCanonical });
    const untrusted = await loadInstalledPackages({ cwd: project });
    expect(untrusted.packages).toEqual([]);
    expect(untrusted.warnings.join('\n')).toContain('opsh trust');
    expect(untrusted.files.projectTrust).toBe('untrusted');

    await fs.writeFile(
      projectPackagesPath(project),
      `version: 1\npackages:\n  - source: ${JSON.stringify(pkg)}\n  - source: ./disabled\n    enabled: false\n`,
    );
    await installLocal(pkg, { source: pkg, scope: 'project', project: projectCanonical });
    await trustProject(project);
    const trusted = await loadInstalledPackages({ cwd: project });
    expect(trusted.packages.map((entry) => entry.name)).toEqual(['project-pkg']);
    expect(trusted.packages[0]?.scope).toBe('project');
  });
});
