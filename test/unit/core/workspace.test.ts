import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Workspace } from '../../../src/core/workspace.js';

const dirs: string[] = [];
const links: string[] = [];

async function tempWorkspace(): Promise<{ root: string; workspace: Workspace }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-workspace-'));
  dirs.push(root);
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.writeFile(path.join(root, 'scripts', 'deploy.sh'), '#!/bin/sh\necho deploy\n');
  return { root, workspace: new Workspace(root) };
}

afterEach(async () => {
  await Promise.all(links.splice(0).map((link) => fs.unlink(link).catch(() => {})));
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('local workspace', () => {
  it('lists files and folders inside the root', async () => {
    const { workspace } = await tempWorkspace();
    const entries = await workspace.list('scripts', { includeFiles: true });
    expect(entries.map((entry) => entry.path)).toContain('scripts/deploy.sh');
  });

  it('indexes files and folders recursively for mentions', async () => {
    const { root, workspace } = await tempWorkspace();
    await fs.mkdir(path.join(root, 'scripts', 'nested'));
    await fs.writeFile(path.join(root, 'scripts', 'nested', 'run.sh'), '');
    await fs.mkdir(path.join(root, 'node_modules'));
    await fs.writeFile(path.join(root, 'node_modules', 'ignored.js'), '');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1');
    await fs.mkdir(path.join(root, '.hidden'));
    await fs.writeFile(path.join(root, '.hidden', 'secret.ts'), '');
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-outside-'));
    dirs.push(outside);
    await fs.symlink(outside, path.join(root, 'scripts', 'outside'));

    const paths = workspace.listTreeSync().map((entry) => entry.path);
    expect(paths).toEqual(
      expect.arrayContaining(['scripts', 'scripts/nested', 'scripts/nested/run.sh']),
    );
    expect(paths).not.toContain('node_modules/ignored.js');
    expect(paths).not.toContain('.env');
    expect(paths.some((entry) => entry.includes('.hidden'))).toBe(false);
    expect(paths.some((entry) => entry.includes('outside'))).toBe(false);
  });

  it('extracts mentioned files and folders from a prompt', async () => {
    const { root, workspace } = await tempWorkspace();
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-outside-'));
    dirs.push(outside);
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');

    const mentions = workspace.mentionsInPromptSync(
      `inspect @scripts/deploy.sh and @scripts/ then @scripts/deploy.sh again; ignore @missing and @${path.join(outside, 'secret.txt')}`,
    );
    expect(mentions).toEqual([
      { path: 'scripts/deploy.sh', type: 'file' },
      { path: 'scripts', type: 'directory' },
    ]);
  });

  it('ignores prose punctuation after a mention', async () => {
    const { workspace } = await tempWorkspace();
    const mentions = workspace.mentionsInPromptSync(
      'check @scripts/deploy.sh, then @scripts/ and @scripts/deploy.sh! (also @scripts/deploy.sh)',
    );
    expect(mentions).toEqual([
      { path: 'scripts/deploy.sh', type: 'file' },
      { path: 'scripts', type: 'directory' },
    ]);
  });

  it('indexes paths relative to a symlinked workspace root', async () => {
    const real = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-workspace-real-'));
    dirs.push(real);
    await fs.writeFile(path.join(real, 'main.ts'), '');
    const link = `${real}-link`;
    links.push(link);
    await fs.symlink(real, link);

    expect(new Workspace(link).listTreeSync().map((entry) => entry.path)).toContain('main.ts');
  });

  it('reads and atomically writes a file', async () => {
    const { root, workspace } = await tempWorkspace();
    const file = await workspace.readText('scripts/deploy.sh');
    expect(file.content).toContain('echo deploy');

    const written = await workspace.writeAtomic('scripts/deploy.sh', '#!/bin/sh\necho next\n');
    expect(written.size).toBeGreaterThan(0);
    expect(await fs.readFile(path.join(root, 'scripts', 'deploy.sh'), 'utf8')).toContain('echo next');
    expect(await fs.readFile(path.join(root, 'scripts', 'deploy.sh.opsh.bak'), 'utf8')).toContain('echo deploy');
  });

  it('reports a missing parent directory clearly', async () => {
    const { workspace } = await tempWorkspace();
    await expect(workspace.writeAtomic('missing/deploy.sh', '#!/bin/sh\n')).rejects.toThrow(
      /parent directory missing does not exist/,
    );
  });

  it('rejects traversal and symlink escapes', async () => {
    const { root, workspace } = await tempWorkspace();
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-outside-'));
    dirs.push(outside);
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'scripts', 'link'));

    await expect(workspace.readText('../outside.txt')).rejects.toThrow(/outside the workspace/);
    await expect(workspace.readText('scripts/link')).rejects.toThrow();
  });

  it('rejects symlink replacement', async () => {
    const { root, workspace } = await tempWorkspace();
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-outside-'));
    dirs.push(outside);
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'scripts', 'link'));

    await expect(workspace.writeAtomic('scripts/link', 'overwrite')).rejects.toThrow(/symbolic link/);
  });

});
