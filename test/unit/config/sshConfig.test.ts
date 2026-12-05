import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { importSshConfig, parseSshConfig } from '../../../src/config/sshConfig.js';

const tempDirs: string[] = [];

async function tempConfig(text: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-ssh-config-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'config');
  await fs.writeFile(file, text);
  return file;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('ssh config parsing', () => {
  it('parses host aliases and ignores wildcards when importing', () => {
    const blocks = parseSshConfig(`
Host web-01
  HostName 10.0.0.5
  User deploy
  Port 2222
  IdentityFile ~/.ssh/id_web
  ProxyJump bastion

Host *.internal
  User root
`);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]?.patterns).toEqual(['web-01']);
    expect(blocks[1]?.options.get('hostname')).toEqual(['10.0.0.5']);
    expect(blocks[2]?.patterns).toEqual(['*.internal']);
  });
});

describe('ssh config import', () => {
  it('does not leak options from earlier hosts into later ones', async () => {
    const file = await tempConfig(`
Host node1
  HostName 192.168.1.240
  User root
  Port 2222
  IdentityFile ~/.ssh/id_ed25519

Host node2
  HostName 192.168.1.241

Host node3
  HostName 192.168.1.242
`);
    const { hosts } = await importSshConfig(file);

    expect(hosts.map((host) => host.name)).toEqual(['node1', 'node2', 'node3']);
    expect(hosts.map((host) => host.address)).toEqual([
      '192.168.1.240',
      '192.168.1.241',
      '192.168.1.242',
    ]);
    expect(hosts[0]).toMatchObject({ user: 'root', port: 2222, auth: { type: 'key' } });
    expect(hosts[1]).toMatchObject({
      user: os.userInfo().username,
      port: 22,
      auth: { type: 'agent' },
    });
    expect(hosts[2]).toMatchObject({
      user: os.userInfo().username,
      port: 22,
      auth: { type: 'agent' },
    });
  });

  it('applies matching wildcard blocks as defaults', async () => {
    const file = await tempConfig(`
Host web
  HostName 10.0.0.5

Host *
  User deploy
  Port 2200
`);
    const { hosts, skipped } = await importSshConfig(file);

    expect(skipped).toEqual(['*']);
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({ name: 'web', address: '10.0.0.5', user: 'deploy', port: 2200 });
  });

  it('keeps OpenSSH first-value precedence for wildcard blocks before hosts', async () => {
    const file = await tempConfig(`
Host *
  User default

Host web
  HostName 10.0.0.5
  User deploy
`);
    const { hosts } = await importSshConfig(file);

    expect(hosts[0]).toMatchObject({ name: 'web', user: 'default' });
  });

  it('expands Windows-style home paths in IdentityFile', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-ssh-home-'));
    tempDirs.push(dir);
    const previousHome = process.env.HOME;
    process.env.HOME = dir;
    try {
      const file = await tempConfig(`
Host win
  HostName 10.0.0.6
  IdentityFile ~\\.ssh\\id_ed25519
`);
      const { hosts } = await importSshConfig(file);
      expect(hosts[0]?.auth).toEqual({
        type: 'key',
        keyPath: path.join(dir, '.ssh', 'id_ed25519'),
      });
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });
});
