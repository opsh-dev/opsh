import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostConfig } from '../../../src/config/types.js';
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
  it('parses host aliases and ignores wildcards when importing', async () => {
    const blocks = await parseSshConfig(`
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
  it('keeps every ProxyJump hop with its user and port', async () => {
    const file = await tempConfig(`
Host a
  ProxyJump ops@bastion:2222
Host b
  ProxyJump ops@b1:2222,ops@b2
Host c
  ProxyJump b1,ops@b2
Host d
  ProxyJump none
`);
    const { hosts } = await importSshConfig(file);

    expect(hosts.map((host) => host.proxyJump)).toEqual([
      'ops@bastion:2222',
      'ops@b1:2222,ops@b2',
      'b1,ops@b2',
      undefined,
    ]);
  });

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

describe('ssh config includes', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** Write files under a temporary ~/.ssh and import its config. */
  async function importHome(files: Record<string, string>) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-ssh-include-'));
    tempDirs.push(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const ssh = path.join(home, '.ssh');
    for (const [name, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(ssh, name)), { recursive: true });
      await fs.writeFile(path.join(ssh, name), text);
    }
    return { ssh, ...(await importSshConfig(path.join(ssh, 'config'))) };
  }
  const summary = (hosts: HostConfig[]) => hosts.map((host) => `${host.user}@${host.name}:${host.port}`);

  it('imports hosts from wildcards, ~, relative paths, and several arguments', async () => {
    const { hosts, warnings } = await importHome({
      config: 'Include config.d/*.conf ~/.ssh/work "with space/hosts"\nInclude missing nothing.d/*\nHost *\n  User ops\n',
      'config.d/20-b.conf': 'Host b\n',
      'config.d/10-a.conf': 'Host a\n  Port 2201\n',
      'config.d/.hidden.conf': 'Host hidden\n',
      'config.d/readme.txt': 'Host readme\n',
      'config.d/dir.conf/x': '',
      work: 'Include nested/[0-9]?\n',
      'nested/1x': 'Host nested\n',
      'nested/ax': 'Host letter\n',
      'with space/hosts': 'Host spaced\n',
    });
    expect(summary(hosts)).toEqual(['ops@a:2201', 'ops@b:22', 'ops@nested:22', 'ops@spaced:22']);
    expect(warnings).toEqual([]);
  });

  it('applies the first value in reading order', async () => {
    const { hosts } = await importHome({
      config: 'User first\nInclude inc\nPort 2000\nHost web\n  User late\n  Port 3000\n',
      inc: 'User second\nPort 1000\nHost web\n  HostName 10.0.0.1\n',
    });
    expect(summary(hosts)).toEqual(['first@web:1000']);
    expect(hosts[0]?.address).toBe('10.0.0.1');
  });

  it('expands tokens in HostName and IdentityFile', async () => {
    const { ssh, hosts, warnings } = await importHome({
      config: [
        'Host web',
        '  HostName %h.example.com',
        '  User ops',
        '  Port 2200',
        '  IdentityFile %d/.ssh/%n-%h-%r-%p-100%%',
        'Host odd',
        '  IdentityFile ~/.ssh/%C',
        '',
      ].join('\n'),
    });
    expect(hosts[0]).toMatchObject({
      address: 'web.example.com',
      auth: { type: 'key', keyPath: path.join(ssh, 'web-web.example.com-ops-2200-100%') },
    });
    expect(hosts[1]?.auth).toEqual({ type: 'agent' });
    expect(warnings).toEqual([
      'IdentityFile ~/.ssh/%C was skipped: it uses a token or variable opsh does not support',
    ]);
  });

  it('picks the first IdentityFile that exists and ignores none', async () => {
    const { ssh, hosts, warnings } = await importHome({
      config: [
        'Host several',
        '  IdentityFile ~/.ssh/missing',
        '  IdentityFile ~/.ssh/one',
        '  IdentityFile ~/.ssh/two',
        'Host missing',
        '  IdentityFile ~/.ssh/missing',
        'Host none',
        '  IdentityFile none',
        '',
      ].join('\n'),
      one: 'key',
      two: 'key',
    });
    expect(hosts.map((host) => host.auth)).toEqual([
      { type: 'key', keyPath: path.join(ssh, 'one') },
      { type: 'key', keyPath: path.join(ssh, 'missing') },
      { type: 'agent' },
    ]);
    expect(warnings).toEqual(['only the first existing IdentityFile is used for: several']);
  });

  it('warns once per unsupported option and names the hosts', async () => {
    const { hosts, warnings } = await importHome({
      config: [
        'Host a',
        '  ProxyCommand ssh -W %h:%p gw',
        '  ProxyJump ignored',
        'Host b',
        '  ProxyCommand nc %h %p',
        '  HostKeyAlias real-b',
        'Host c',
        '  ProxyJump gw',
        'Host d',
        '  ProxyCommand none',
        'Match user x',
        '  Port 1',
        'Match user y',
        '  Port 2',
        'Host *',
        '  ProxyCommand nc %h %p',
        '',
      ].join('\n'),
    });
    expect(hosts.map((host) => host.proxyJump)).toEqual([undefined, undefined, 'gw', undefined]);
    expect(hosts.map((host) => host.proxyCommand)).toEqual(['ssh -W %h:%p gw', 'nc %h %p', undefined, undefined]);
    expect(hosts.map((host) => host.hostKeyAlias)).toEqual([undefined, 'real-b', undefined, undefined]);
    expect(warnings).toEqual(['Match blocks are not supported; their settings were ignored']);
  });

  it('keeps a ProxyCommand exactly as written and skips an unusable HostKeyAlias', async () => {
    const { hosts, warnings } = await importHome({
      config: [
        'Host a',
        `  ProxyCommand = sh -c "aws ssm start-session --target %h --parameters 'portNumber=%p' # x"`,
        '  ProxyCommand ignored',
        '  HostKeyAlias *',
        '',
      ].join('\n'),
    });
    expect(hosts[0]?.proxyCommand).toBe(
      `sh -c "aws ssm start-session --target %h --parameters 'portNumber=%p' # x"`,
    );
    expect(hosts[0]?.hostKeyAlias).toBeUndefined();
    expect(warnings).toEqual(['HostKeyAlias * of a was skipped: it is not a plain name']);
  });

  it('limits an include inside a Host block to that host', async () => {
    const { hosts, skipped } = await importHome({
      config: 'Host web\n  Include web.conf\n  Port 2222\nHost db\nHost *.lan\n  Include web.conf\n  Port 1\n',
      'web.conf': 'User deploy\nHost db\n  User wrong\nHost web\n  HostName 10.0.0.9\n',
    });
    // `Port` still belongs to `Host web` although the included file ended on another Host.
    expect(summary(hosts)).toEqual(['deploy@web:2222', `${os.userInfo().username}@db:22`]);
    expect(hosts[0]?.address).toBe('10.0.0.9');
    expect(skipped).toEqual(['*.lan']);
  });

  it('ignores includes inside Match blocks', async () => {
    const { hosts } = await importHome({ config: 'Match all\n  Include inc\nHost web\n', inc: 'Host hidden\n' });
    expect(hosts.map((host) => host.name)).toEqual(['web']);
  });

  it('warns about loops and unsupported paths without failing', async () => {
    const { ssh, hosts, warnings } = await importHome({
      config: 'Include loop.d/*\nInclude ${HOME}/x\nHost web\n',
      'loop.d/a': 'Host a\nInclude loop.d/*\n',
      'loop.d/b': 'Host b\nInclude config\n',
    });
    expect(hosts.map((host) => host.name).sort()).toEqual(['a', 'b', 'web']);
    expect(warnings).toContain(`${path.join(ssh, 'config')} includes itself; the repeated include was skipped`);
    expect(warnings.some((warning) => warning.startsWith('Include ${HOME}/x was skipped'))).toBe(true);
  });

  it('bounds files that include each other', async () => {
    const files: Record<string, string> = { config: 'Include many/*\nHost web\n' };
    for (let index = 0; index < 12; index++) files[`many/${index}`] = `Host h${index}\nHost *\nInclude many/*\n`;
    const { hosts, warnings } = await importHome(files);
    expect(hosts.map((host) => host.name)).toContain('web');
    expect(warnings).toContain('only the first 500 included files were read');
  });
});
