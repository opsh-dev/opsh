import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HostConfig } from '../../src/config/types.js';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { isProcessAlive } from '../../src/util/process.js';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

const available = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');

describe.skipIf(!available)('proxyCommand and hostKeyAlias', () => {
  let target: LocalSshd;
  let jump: LocalSshd;
  let dir: string;
  let relay: string;
  let pidFile: string;

  beforeAll(async () => {
    [target, jump] = await Promise.all([LocalSshd.create(), LocalSshd.create()]);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-proxy-'));
    pidFile = path.join(dir, 'pid');
    const script = path.join(dir, 'relay.cjs');
    await fs.writeFile(
      script,
      `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
       const s = require('net').connect(Number(process.argv[3]), process.argv[2]);
       process.stdin.pipe(s); s.pipe(process.stdout);`,
    );
    // The wrapper shell stays, so stopping must reach its child too.
    relay = `sh -c '"${process.execPath}" "${script}" 127.0.0.1 %p; exit $?'`;
  });

  afterAll(async () => {
    await target?.stop();
    await jump?.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function managerFor(hosts: HostConfig[], known: string, policy: 'strict' | 'accept-new' = 'strict') {
    const file = path.join(dir, `known-${Math.random()}`);
    await fs.writeFile(file, known);
    const manager = new ConnectionManager({
      hosts,
      app: testAppConfig(),
      ssh: { ...testSshConfig(file), hostKeyPolicy: policy },
      prompts: noPrompts,
    });
    return { manager, file };
  }

  const key = (name: string, sshd: LocalSshd): string => `${name} ${sshd.hostKeyType} ${sshd.hostKeyBase64}\n`;
  const relayPid = async (): Promise<number> => Number(await fs.readFile(pidFile, 'utf8'));
  const gone = async (pid: number): Promise<void> => {
    await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), { timeout: 5_000 });
  };

  it('connects through the command, moves large output, and ends it on disconnect', async () => {
    // The address does not resolve, so only the command can reach the server.
    const host = target.hostConfig('web', { address: 'web.invalid', proxyCommand: relay });
    const { manager } = await managerFor([host], key(`[web.invalid]:${target.port}`, target));
    await manager.connect('web');
    const result = await manager.exec('web', 'head -c 5000000 /dev/zero | tr "\\0" x', {
      timeoutMs: 20_000,
      maxCaptureBytes: 6_000_000,
    });
    expect(result.stdout.length).toBe(5_000_000);
    const pid = await relayPid();
    expect(isProcessAlive(pid)).toBe(true);
    await manager.disconnect('web');
    await gone(pid);
    await manager.shutdown();
  });

  it('checks the alias without a port, and refuses a changed key under it', async () => {
    const host = target.hostConfig('web', { hostKeyAlias: 'web-key' });
    const good = await managerFor([host], key('web-key', target));
    await good.manager.connect('web');
    await good.manager.shutdown();

    // The address is known with the right key, but the alias decides.
    const changed = await managerFor([host], target.knownHostsLine() + key('web-key', jump));
    await changed.manager.connect('web');
    expect(changed.manager.error('web')).toContain('HOST KEY MISMATCH for web-key');

    const unknown = await managerFor([host], target.knownHostsLine());
    await unknown.manager.connect('web');
    expect(unknown.manager.status('web')).toBe('error');
    expect(unknown.manager.error('web')).toMatch(/Host key for web-key is not in .*SHA256:/);
    expect(unknown.manager.error('web')).not.toContain('ssh-keyscan');
  });

  it('records a first-seen key under the alias with accept-new', async () => {
    const host = target.hostConfig('web', { hostKeyAlias: 'web-key' });
    const { manager, file } = await managerFor([host], '', 'accept-new');
    await manager.connect('web');
    await manager.shutdown();
    expect(await fs.readFile(file, 'utf8')).toBe(key('web-key', target));
  });

  it('uses the command of the first jump host', async () => {
    const bastion = jump.hostConfig('bastion', { address: 'jump.invalid', proxyCommand: relay, hostKeyAlias: 'jump-key' });
    const web = target.hostConfig('web', { proxyJump: 'bastion' });
    const { manager } = await managerFor([bastion, web], key('jump-key', jump) + target.knownHostsLine());
    await manager.connect('web');
    expect((await manager.exec('web', 'printf ok', { timeoutMs: 5_000 })).stdout).toBe('ok');
    const pid = await relayPid();
    await manager.shutdown();
    await gone(pid);
  });

  it('reports why the command failed, without calling it a login failure', async () => {
    const host = target.hostConfig('web', {
      proxyCommand: `sh -c 'printf "\\033[2Jproxy: authentication failed" >&2; exit 7'`,
    });
    const { manager } = await managerFor([host], target.knownHostsLine());
    await expect(manager.connect('web')).rejects.toThrow(
      /proxyCommand of web exited with code 7\n[^\u001b]*proxy: authentication failed$/,
    );
    expect(manager.status('web')).not.toBe('auth-failed');
    await manager.shutdown();
  });

  it('ends the command when login fails before SSH starts', async () => {
    await fs.rm(pidFile, { force: true });
    const host = target.hostConfig('web', { proxyCommand: relay, auth: { type: 'password' } });
    const { manager } = await managerFor([host], target.knownHostsLine());
    const prompted = manager as unknown as { options: { prompts: typeof noPrompts } };
    prompted.options.prompts = {
      ...noPrompts,
      password: async () => {
        await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 5_000 });
        throw new Error('cancelled');
      },
    };
    await manager.connect('web');
    expect(manager.status('web')).toBe('auth-failed');
    await gone(await relayPid());
    await manager.shutdown();
  });
});
