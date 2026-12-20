import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { cmdPackages } from '../../../src/cli/commands/packages.js';
import { packagesLockPath, packagesPath, projectPackagesPath } from '../../../src/util/paths.js';

async function makePackage(root: string, name: string): Promise<void> {
  await fs.mkdir(path.join(root, 'commands'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', opsh: { commands: ['commands'] } }),
  );
  await fs.writeFile(
    path.join(root, 'commands', `${name}.md`),
    `---\ndescription: ${name}\n---\n\nCheck $1.\n`,
  );
}

describe('packages CLI', () => {
  let root: string;
  let project: string;
  let output: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-packages-cli-'));
    project = path.join(root, 'project');
    await fs.mkdir(project, { recursive: true });
    vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'config'));
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('adds, lists, updates, and removes a local package', async () => {
    const pkg = path.join(root, 'pkg');
    await makePackage(pkg, 'local-pkg');

    await cmdPackages(['add', pkg]);
    expect(output).toContain('added package "local-pkg@1.0.0"');
    expect(await fs.stat(packagesPath())).toBeTruthy();
    expect(await fs.stat(packagesLockPath())).toBeTruthy();

    output = '';
    await cmdPackages(['list', '--json']);
    const listed = JSON.parse(output) as { packages: Array<Record<string, unknown>> };
    expect(listed.packages[0]).toMatchObject({
      source: pkg,
      scope: 'user',
      state: 'installed',
      name: 'local-pkg',
      version: '1.0.0',
    });
    expect(listed.packages[0]?.resources).toMatchObject({ commands: 1 });

    output = '';
    await cmdPackages(['update']);
    expect(output).toContain('updated package "local-pkg@1.0.0"');

    output = '';
    await cmdPackages(['remove', 'local-pkg']);
    expect(output).toContain(`removed package "${pkg}"`);
    const declarations = parse(await fs.readFile(packagesPath(), 'utf8')) as { packages: unknown[] };
    expect(declarations.packages).toEqual([]);
  });

  it('writes project declarations and reminds the operator to trust them', async () => {
    const pkg = path.join(root, 'pkg');
    await makePackage(pkg, 'project-pkg');
    await cmdPackages(['add', pkg, '--project']);
    expect(output).toContain('opsh trust');
    const declarations = parse(await fs.readFile(projectPackagesPath(project), 'utf8')) as {
      packages: Array<{ source: string }>;
    };
    expect(declarations.packages).toEqual([{ source: pkg }]);

    output = '';
    await cmdPackages(['remove', 'project-pkg', '--project']);
    expect(output).toContain('opsh trust');
  });

  it('rejects replacing a declaration without --force', async () => {
    const pkg = path.join(root, 'pkg');
    await makePackage(pkg, 'local-pkg');
    await cmdPackages(['add', pkg]);
    await expect(cmdPackages(['add', pkg])).rejects.toThrow('--force');
    await cmdPackages(['add', pkg, '--force']);
  });
});
