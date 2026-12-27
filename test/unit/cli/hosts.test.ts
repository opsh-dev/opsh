import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { cmdHostsAdd, cmdHostsImport } from '../../../src/cli/commands/hosts.js';
import { hostsPath } from '../../../src/util/paths.js';

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-hosts-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  vi.stubEnv('XDG_DATA_HOME', path.join(home, '.local', 'share'));
  vi.stubEnv('XDG_CACHE_HOME', path.join(home, '.cache'));
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

interface StoredHost {
  name: string;
  address: string;
  platform?: string;
  shell?: string;
  commandAllowlist?: string[];
}

async function storedHosts(): Promise<StoredHost[]> {
  const file = parse(await fs.readFile(hostsPath(), 'utf8')) as { hosts?: StoredHost[] };
  return file.hosts ?? [];
}

async function storedHost(name: string): Promise<StoredHost | undefined> {
  return (await storedHosts()).find((host) => host.name === name);
}

describe('host CLI target metadata', () => {
  it('defaults a new host to auto detection', async () => {
    await cmdHostsAdd(['--name', 'new-01', '--address', '10.0.0.20', '--user', 'ops']);
    expect(await storedHost('new-01')).toMatchObject({ platform: 'auto' });
  });

  it('marks newly imported hosts for auto detection', async () => {
    await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.ssh', 'config'),
      ['Host fresh', '  HostName 10.0.0.50', '  User ops'].join('\n'),
    );

    await cmdHostsImport([]);

    expect(await storedHost('fresh')).toMatchObject({
      address: '10.0.0.50',
      platform: 'auto',
    });
  });

  it('preserves platform and shell when updating a host', async () => {
    await cmdHostsAdd([
      '--name',
      'mac-01',
      '--address',
      '10.0.0.1',
      '--user',
      'ops',
      '--platform',
      'darwin',
      '--shell',
      'bash',
    ]);
    await cmdHostsAdd(['--name', 'mac-01', '--address', '10.0.0.2', '--user', 'ops']);

    expect(await storedHost('mac-01')).toMatchObject({
      address: '10.0.0.2',
      platform: 'darwin',
      shell: 'bash',
    });
  });

  it('preserves a vendor allowlist when updating a host', async () => {
    await cmdHostsAdd([
      '--name',
      'edge',
      '--address',
      '10.0.0.9',
      '--user',
      'ops',
      '--platform',
      'ios',
      '--allow-command',
      'show version',
    ]);
    await cmdHostsAdd(['--name', 'edge', '--address', '10.0.0.10', '--user', 'ops']);

    expect(await storedHost('edge')).toMatchObject({
      address: '10.0.0.10',
      platform: 'ios',
      commandAllowlist: ['show version'],
    });
  });

  it('preserves target metadata when importing over an existing host', async () => {
    await cmdHostsAdd([
      '--name',
      'edge',
      '--address',
      '10.0.0.9',
      '--user',
      'ops',
      '--platform',
      'ios',
      '--allow-command',
      'show version',
    ]);
    await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.ssh', 'config'),
      ['Host edge', '  HostName 10.0.0.99', '  User ops'].join('\n'),
    );

    await cmdHostsImport(['--update']);

    expect(await storedHost('edge')).toMatchObject({
      address: '10.0.0.99',
      platform: 'ios',
      commandAllowlist: ['show version'],
    });
  });

  it('replaces only connection fields when importing with --update', async () => {
    const keyPath = path.join(home, '.ssh', 'id');
    const web = {
      name: 'web',
      address: '10.0.0.4',
      port: 2200,
      user: 'old',
      auth: { type: 'key', keyPath, passphraseEnv: 'WEB_PASSPHRASE' },
      proxyJump: 'old-bastion',
      tags: ['web', 'prod'],
      group: 'eu-west',
      connect: 'lazy',
      platform: 'linux',
    };
    await fs.mkdir(path.dirname(hostsPath()), { recursive: true });
    await fs.writeFile(hostsPath(), JSON.stringify({ groups: ['eu-west'], hosts: [web] }));
    await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.ssh', 'config'),
      `Host web\n  HostName 10.0.0.5\n  User deploy\n  IdentityFile ${keyPath}\n`,
    );

    await cmdHostsImport(['--update']);

    const { proxyJump: _removed, ...kept } = web;
    expect(await storedHost('web')).toEqual({ ...kept, address: '10.0.0.5', port: 22, user: 'deploy' });
  });

  it('stores proxy command and host key alias, and updates them on import', async () => {
    await cmdHostsAdd([
      '--name', 'web', '--address', '10.0.0.1', '--user', 'ops',
      '--proxy-command', 'nc %h %p', '--host-key-alias', 'web-key',
    ]);
    expect(await storedHost('web')).toMatchObject({ proxyCommand: 'nc %h %p', hostKeyAlias: 'web-key' });

    const config = path.join(home, '.ssh', 'config');
    await fs.mkdir(path.dirname(config), { recursive: true });
    await fs.writeFile(config, 'Host web\n  ProxyCommand relay "%h" %p\n  HostKeyAlias other\n');
    await cmdHostsImport([]);
    expect(await storedHost('web')).toMatchObject({ proxyCommand: 'nc %h %p' });
    await cmdHostsImport(['--update']);
    expect(await storedHost('web')).toMatchObject({ proxyCommand: 'relay "%h" %p', hostKeyAlias: 'other' });

    await fs.writeFile(config, 'Host web\n  ProxyJump gw\n');
    await cmdHostsImport(['--update']);
    const jumped = await storedHost('web');
    expect(jumped).toMatchObject({ proxyJump: 'gw' });
    expect(jumped).not.toHaveProperty('proxyCommand');
    expect(jumped).not.toHaveProperty('hostKeyAlias');
  });
});
