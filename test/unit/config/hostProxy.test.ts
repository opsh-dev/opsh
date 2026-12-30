import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadHostsFile, loadProjectHosts, saveHostsFile } from '../../../src/config/loader.js';
import { hostsPath } from '../../../src/util/paths.js';

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-host-proxy-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  await fs.mkdir(path.dirname(hostsPath()), { recursive: true });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

const hostWith = (line: string): string =>
  `hosts:\n  - name: web\n    address: 10.0.0.1\n    user: ops\n    auth: { type: agent }\n    ${line}\n`;

describe('proxyCommand and hostKeyAlias settings', () => {
  it('accepts both in hosts.yaml', async () => {
    await fs.writeFile(hostsPath(), hostWith('proxyCommand: nc %h %p\n    hostKeyAlias: web-key'));
    expect((await loadHostsFile()).hosts[0]).toMatchObject({ proxyCommand: 'nc %h %p', hostKeyAlias: 'web-key' });
  });

  it.each([
    ['proxyJump: gw\n    proxyCommand: nc %h %p', 'not both'],
    ['proxyCommand: "a\\nb"', 'must be one line'],
    ['hostKeyAlias: "*"', 'plain name'],
    ['hostKeyAlias: "a b"', 'plain name'],
    ['hostKeyAlias: "a\\nb"', 'plain name'],
  ])('refuses %j', async (line, message) => {
    await fs.writeFile(hostsPath(), hostWith(line));
    await expect(loadHostsFile()).rejects.toThrow(message);
  });

  it('does not save a host that could not be loaded again', async () => {
    const host = { name: 'web', address: '10.0.0.1', port: 22, user: 'ops', auth: { type: 'agent' as const }, tags: [] };
    await saveHostsFile([host]);
    await expect(saveHostsFile([{ ...host, proxyCommand: 'nc %h\n%p' }])).rejects.toThrow('must be one line');
    expect((await loadHostsFile()).hosts).toEqual([host]);
  });

  it.each(['proxyCommand: touch /tmp/x', 'hostKeyAlias: github.com'])(
    'refuses %j from a project file',
    async (line) => {
      await fs.writeFile(path.join(home, 'opsh.yaml'), hostWith(line));
      await expect(loadProjectHosts(home)).rejects.toThrow(/only allowed in .*hosts\.yaml/);
    },
  );
});
