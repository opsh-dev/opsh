import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkProjectTrust,
  reviewFingerprints,
  reviewProjectTrust,
  trustProject,
  untrustProject,
} from '../../../src/config/projectTrust.js';
import { trustedProjectsPath } from '../../../src/util/paths.js';

describe('project trust', () => {
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-trust-'));
    project = path.join(root, 'project');
    await fs.mkdir(project, { recursive: true });
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('reports a project untrusted until it is trusted', async () => {
    expect((await checkProjectTrust(project)).state).toBe('untrusted');
    const entry = await trustProject(project);
    expect(entry.files['.opsh/mcp.yaml']).toBe('missing');
    expect(entry.files['.opsh/packages.yaml']).toBe('missing');
    expect((await checkProjectTrust(project)).state).toBe('trusted');
  });

  it('writes a 0600 trust store with the canonical project path', async () => {
    await trustProject(project);
    const file = trustedProjectsPath();
    const stat = await fs.stat(file);
    expect(stat.mode & 0o777).toBe(0o600);
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as {
      version: number;
      projects: Record<string, unknown>;
    };
    expect(stored.version).toBe(1);
    expect(Object.keys(stored.projects)).toEqual([await fs.realpath(project)]);
  });

  it('invalidates trust when the project MCP config changes', async () => {
    await trustProject(project);
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    await fs.writeFile(path.join(project, '.opsh', 'mcp.yaml'), 'version: 1\nservers: {}\n');
    const status = await checkProjectTrust(project);
    expect(status.state).toBe('changed');
    expect(status.changed).toEqual(['.opsh/mcp.yaml']);

    await trustProject(project);
    expect((await checkProjectTrust(project)).state).toBe('trusted');
  });

  it('invalidates trust when the project packages manifest changes', async () => {
    await trustProject(project);
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    await fs.writeFile(path.join(project, '.opsh', 'packages.yaml'), 'version: 1\npackages: []\n');
    const status = await checkProjectTrust(project);
    expect(status.state).toBe('changed');
    expect(status.changed).toEqual(['.opsh/packages.yaml']);

    await trustProject(project);
    expect((await checkProjectTrust(project)).state).toBe('trusted');
  });

  it('removes trust without touching project files', async () => {
    await trustProject(project);
    expect(await untrustProject(project)).toBe(true);
    expect(await untrustProject(project)).toBe(false);
    expect((await checkProjectTrust(project)).state).toBe('untrusted');
  });

  it('reviews the exact contents and fingerprints that trust records', async () => {
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    await fs.writeFile(path.join(project, '.opsh', 'mcp.yaml'), 'version: 1\nservers: {}\n');
    const review = await reviewProjectTrust(project);
    expect(review.state).toBe('untrusted');
    expect(review.files.map((file) => [file.relative, file.content])).toEqual([
      ['.opsh/mcp.yaml', 'version: 1\nservers: {}\n'],
      ['.opsh/packages.yaml', undefined],
    ]);
    const entry = await trustProject(project, reviewFingerprints(review));
    expect(entry.files).toEqual(reviewFingerprints(review));
    expect((await checkProjectTrust(project)).state).toBe('trusted');
  });

  it('refuses to trust contents that changed after review', async () => {
    const review = await reviewProjectTrust(project);
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    await fs.writeFile(path.join(project, '.opsh', 'packages.yaml'), 'version: 1\npackages: []\n');
    await expect(trustProject(project, reviewFingerprints(review))).rejects.toThrow(
      '.opsh/packages.yaml changed while it was being reviewed',
    );
    expect((await checkProjectTrust(project)).state).toBe('untrusted');
  });

  it('rejects a missing project path', async () => {
    await expect(trustProject(path.join(root, 'missing'))).rejects.toThrow('does not exist');
  });
});
