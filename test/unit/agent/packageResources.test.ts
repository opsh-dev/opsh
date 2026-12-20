import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hashPackageDirectory,
  packageLockKey,
  readPackageManifest,
  writePackageLock,
  type PackageLock,
} from '../../../src/config/packages.js';
import { loadContextSources } from '../../../src/agent/contextSources.js';
import { loadCustomCommands } from '../../../src/agent/customCommands.js';
import { loadRunbooks } from '../../../src/agent/runbooks.js';
import { loadCustomThemes } from '../../../src/ui/theme.js';
import { packagesLockPath, packagesPath } from '../../../src/util/paths.js';

const builtinTheme = fileURLToPath(new URL('../../../src/ui/theme/assets/gruvbox.json', import.meta.url));

describe('package resource discovery', () => {
  let root: string;
  let configHome: string;
  let dataHome: string;
  let project: string;
  let packageRoot: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-package-resources-'));
    configHome = path.join(root, 'config');
    dataHome = path.join(root, 'data');
    project = path.join(root, 'project');
    packageRoot = path.join(root, 'pkg');
    await fs.mkdir(path.join(configHome, 'opsh'), { recursive: true });
    await fs.mkdir(project, { recursive: true });
    vi.stubEnv('XDG_CONFIG_HOME', configHome);
    vi.stubEnv('XDG_DATA_HOME', dataHome);
    await fs.mkdir(path.join(packageRoot, 'skills', 'nginx'), { recursive: true });
    await fs.mkdir(path.join(packageRoot, 'commands'), { recursive: true });
    await fs.mkdir(path.join(packageRoot, 'runbooks'), { recursive: true });
    await fs.mkdir(path.join(packageRoot, 'themes'), { recursive: true });
    await fs.writeFile(
      path.join(packageRoot, 'package.json'),
      JSON.stringify({
        name: 'ops-pack',
        version: '2.0.0',
        opsh: { skills: ['skills'], commands: ['commands'], runbooks: ['runbooks'], themes: ['themes'] },
      }),
    );
    await fs.writeFile(
      path.join(packageRoot, 'skills', 'nginx', 'SKILL.md'),
      '---\ndescription: Package nginx workflow.\n---\n\nCheck upstreams.\n',
    );
    await fs.writeFile(
      path.join(packageRoot, 'commands', 'nginx-package.md'),
      '---\ndescription: Package command\n---\n\nCheck $1.\n',
    );
    await fs.writeFile(
      path.join(packageRoot, 'runbooks', 'package-check.yaml'),
      'name: Package check\nsteps:\n  - name: check\n    command: uptime\n',
    );
    await fs.copyFile(builtinTheme, path.join(packageRoot, 'themes', 'package-theme.json'));
    await fs.writeFile(packagesPath(), 'version: 1\npackages:\n  - source: ./pkg\n');

    const manifest = await readPackageManifest(packageRoot);
    const lock: PackageLock = {
      version: 1,
      packages: {
        [packageLockKey('user', undefined, './pkg')]: {
          source: './pkg',
          scope: 'user',
          name: manifest.name,
          version: manifest.version,
          path: packageRoot,
          hash: await hashPackageDirectory(packageRoot),
          installedAt: new Date().toISOString(),
        },
      },
    };
    await writePackageLock(lock);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('loads package skills and commands with provenance', async () => {
    const sources = await loadContextSources({
      workspaceRoot: project,
      userConfigDir: path.join(configHome, 'opsh'),
    });
    expect(sources.warnings).toEqual([]);
    expect(sources.skills).toEqual([
      expect.objectContaining({
        id: 'nginx',
        packageName: 'ops-pack',
        description: 'Package nginx workflow.',
      }),
    ]);
    const commands = await loadCustomCommands({
      workspaceRoot: project,
      userConfigDir: path.join(configHome, 'opsh'),
    });
    expect(commands.warnings).toEqual([]);
    expect(commands.commands).toEqual([
      expect.objectContaining({
        name: 'nginx-package',
        packageName: 'ops-pack',
        body: 'Check $1.',
      }),
    ]);
  });

  it('loads package runbooks and themes, and refuses deleting package runbooks', async () => {
    const runbooks = await loadRunbooks(project);
    expect(runbooks.warnings).toEqual([]);
    expect(runbooks.runbooks).toEqual([
      expect.objectContaining({
        id: 'package-check',
        packageName: 'ops-pack',
        source: 'user',
      }),
    ]);
    const { deleteRunbook } = await import('../../../src/agent/runbooks.js');
    await expect(deleteRunbook('package-check', project)).rejects.toThrow('provided by package');

    const themes = await loadCustomThemes({ cwd: project });
    expect(themes.warnings).toEqual([]);
    expect(themes.loaded).toContain('package-theme');
  });

  it('lets local files override package resources within a scope', async () => {
    await fs.mkdir(path.join(project, '.opsh', 'commands'), { recursive: true });
    await fs.writeFile(
      path.join(project, '.opsh', 'commands', 'nginx-package.md'),
      '---\ndescription: Local override\n---\n\nLocal body.\n',
    );
    const commands = await loadCustomCommands({
      workspaceRoot: project,
      userConfigDir: path.join(configHome, 'opsh'),
    });
    expect(commands.commands.find((entry) => entry.name === 'nginx-package')).toMatchObject({
      description: 'Local override',
      scope: 'project',
    });
    expect(commands.commands.find((entry) => entry.name === 'nginx-package')?.packageName).toBeUndefined();
  });
});
