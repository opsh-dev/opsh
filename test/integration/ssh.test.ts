import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { mapLimit } from '../../src/util/mapLimit.js';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';
import type { HostConfig } from '../../src/config/types.js';

const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');

describe.skipIf(!sshdAvailable)('real OpenSSH integration', () => {
  let target: LocalSshd;
  let jump: LocalSshd;

  beforeAll(async () => {
    target = await LocalSshd.create();
    jump = await LocalSshd.create();
  });

  afterAll(async () => {
    await target?.stop();
    await jump?.stop();
  });

  function managerFor(hosts: HostConfig[], knownHostsFile: string): ConnectionManager {
    return new ConnectionManager({
      hosts,
      app: testAppConfig(),
      ssh: testSshConfig(knownHostsFile),
      prompts: noPrompts,
    });
  }

  it('connects with a key and runs a command', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    expect(manager.status('local')).toBe('connected');
    const result = await manager.exec('local', 'printf "hello from real ssh"', { timeoutMs: 5000 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('hello from real ssh');
    const concurrent = await Promise.all([
      manager.exec('local', 'sleep 0.2; printf one', { timeoutMs: 5000 }),
      manager.exec('local', 'sleep 0.2; printf two', { timeoutMs: 5000 }),
    ]);
    expect(concurrent.map((entry) => entry.stdout).sort()).toEqual(['one', 'two']);
    await manager.shutdown();
  });

  it('preserves a non-zero remote exit code', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const result = await manager.exec('local', 'sh -c "exit 127"', { timeoutMs: 5000 });
    expect(result.exitCode).toBe(127);
    await manager.shutdown();
  });

  it('runs commands with the non-Linux POSIX wrapper', async () => {
    const manager = managerFor(
      [target.hostConfig('fallback', { platform: 'darwin' })],
      target.knownHostsFile,
    );
    await manager.connect('fallback');
    const result = await manager.exec('fallback', 'printf fallback-ok', { timeoutMs: 5000 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('fallback-ok');
    await manager.shutdown();
  });

  it('probes the target platform with fixed read-only commands', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    expect(await manager.probePlatform('local', 5000)).toBe('linux');
    await manager.shutdown();
  });

  it('lists, moves, creates, and recursively deletes over SFTP without following symlinks', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-sftp-'));
    const outside = path.join(os.tmpdir(), `opsh-sftp-outside-${process.pid}`);
    try {
      await fs.writeFile(path.join(dir, 'a.txt'), 'a');
      await fs.writeFile(outside, 'keep me');
      await fs.symlink(outside, path.join(dir, 'link'));
      await manager.makeDirectory('local', path.join(dir, 'nested', 'deep'), true, 5000);
      await manager.movePath('local', path.join(dir, 'a.txt'), path.join(dir, 'nested', 'a.txt'), 5000);
      const entries = await manager.listDirectory('local', path.join(dir, 'nested'), 5000);
      expect(entries.map((entry) => entry.name)).toContain('a.txt');
      expect(entries.find((entry) => entry.name === 'a.txt')?.isDirectory).toBe(false);
      await manager.deletePath('local', dir, true, 5000);
      await expect(fs.access(dir)).rejects.toThrow();
      // The symlink is removed, never followed.
      expect(await fs.readFile(outside, 'utf8')).toBe('keep me');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rm(outside, { force: true });
      await manager.shutdown();
    }
  });

  it('bounds captured output and reports truncation', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const result = await manager.exec('local', `head -c 5000 /dev/zero | tr '\\000' x`, {
      timeoutMs: 5000,
      maxCaptureBytes: 1024,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdoutTruncated).toBe(true);
    expect(result.stdoutBytes).toBe(5000);
    expect(result.stdout).toContain('bytes omitted');
    expect(result.stdout.length).toBeLessThan(2000);
    await manager.shutdown();
  });

  it('runs commands on 3 hosts in parallel', async () => {
    const hosts = ['web-01', 'web-02', 'web-03'].map((name) => target.hostConfig(name));
    const manager = managerFor(hosts, target.knownHostsFile);
    await Promise.all(hosts.map((host) => manager.connect(host.name)));
    const started = Date.now();
    const results = await Promise.all(
      hosts.map((host) => manager.exec(host.name, `sleep 0.25; printf "${host.name}"`, { timeoutMs: 5000 })),
    );
    const elapsed = Date.now() - started;
    expect(results.map((result) => result.stdout)).toEqual(['web-01', 'web-02', 'web-03']);
    expect(elapsed).toBeLessThan(1200);
    await manager.shutdown();
  });

  it('connects through a jump host', async () => {
    const combined = path.join(os.tmpdir(), `opsh-known-${process.pid}-${Date.now()}`);
    await fs.writeFile(combined, `${jump.knownHostsLine()}${target.knownHostsLine()}`);
    const jumpHost = jump.hostConfig('bastion');
    const through = target.hostConfig('behind-jump', { proxyJump: 'bastion' });
    const manager = managerFor([jumpHost, through], combined);
    await manager.connect('behind-jump');
    expect(manager.status('behind-jump')).toBe('connected');
    const result = await manager.exec('behind-jump', 'printf jump-ok', { timeoutMs: 5000 });
    expect(result.stdout).toBe('jump-ok');
    await manager.shutdown();
    await fs.unlink(combined).catch(() => undefined);
  });

  it('connects through a jump host alias with an explicit user and port', async () => {
    const combined = path.join(os.tmpdir(), `opsh-known-hop-${process.pid}-${Date.now()}`);
    await fs.writeFile(combined, `${jump.knownHostsLine()}${target.knownHostsLine()}`);
    const real = jump.hostConfig('bastion');
    // Wrong user and port in the inventory prove that the hop overrides both.
    const jumpHost = { ...real, user: 'nobody', port: 1 };
    const through = target.hostConfig('behind-jump', { proxyJump: `${real.user}@bastion:${real.port}` });
    const manager = managerFor([jumpHost, through], combined);
    await manager.connect('behind-jump');
    expect(manager.status('behind-jump')).toBe('connected');
    await manager.shutdown();
    await fs.unlink(combined).catch(() => undefined);
  });

  async function readPid(file: string): Promise<number | undefined> {
    for (let i = 0; i < 20; i++) {
      try {
        const pid = Number((await fs.readFile(file, 'utf8')).trim());
        if (Number.isFinite(pid) && pid > 0) return pid;
      } catch {
        // Wait for the remote shell to write its pid.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return undefined;
  }

  async function waitForExit(pid: number): Promise<boolean> {
    for (let i = 0; i < 30; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  it('kills a timed-out command remotely, including its children', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const pidFile = path.join(os.tmpdir(), `opsh-timeout-${process.pid}-${Date.now()}`);
    const childPidFile = `${pidFile}.child`;
    const result = await manager.exec(
      'local',
      `echo $$ > ${pidFile}; sleep 30 & echo $! > ${childPidFile}; wait`,
      { timeoutMs: 700 },
    );
    expect(result.timedOut).toBe(true);
    expect(result.remoteKilled).toBe(true);
    const pid = await readPid(pidFile);
    const childPid = await readPid(childPidFile);
    expect(pid).toBeGreaterThan(0);
    expect(childPid).toBeGreaterThan(0);
    expect(await waitForExit(pid!)).toBe(true);
    expect(await waitForExit(childPid!)).toBe(true);
    await fs.unlink(pidFile).catch(() => undefined);
    await fs.unlink(childPidFile).catch(() => undefined);
    await manager.shutdown();
  });

  it('starts and stops a command by handle', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const pidFile = path.join(os.tmpdir(), `opsh-stop-${process.pid}-${Date.now()}`);
    const handle = await manager.startExec('local', `echo $$ > ${pidFile}; sleep 30`, {
      timeoutMs: 30_000,
    });
    let pid: number | undefined;
    for (let i = 0; i < 20; i++) {
      try {
        pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
        if (Number.isFinite(pid) && pid > 0) break;
      } catch {
        // Wait for the remote shell to write its pid.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(pid).toBeGreaterThan(0);

    handle.stop('killed');
    const result = await handle.result;
    expect(result.stopReason).toBe('killed');
    expect(result.remoteKilled).toBe(true);

    let alive = true;
    for (let i = 0; i < 30; i++) {
      try {
        process.kill(pid!, 0);
        alive = true;
      } catch {
        alive = false;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(alive).toBe(false);
    await fs.unlink(pidFile).catch(() => undefined);
    await manager.shutdown();
  });

  it('opens an interactive PTY', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const connection = manager.connection('local');
    expect(connection).toBeDefined();
    let output = '';
    let closed!: () => void;
    const done = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const terminal = await connection!.openTerminal(
      { term: 'xterm-256color', cols: 80, rows: 24 },
      {
        onData: (chunk) => {
          output += chunk.toString();
        },
        onClose: () => closed(),
      },
    );
    terminal.write('printf "pty-ok\\n"; exit\n');
    await done;
    expect(output).toContain('pty-ok');
    await manager.shutdown();
  });

  it('refuses a changed host key', async () => {
    const known = path.join(os.tmpdir(), `opsh-bad-known-${process.pid}-${Date.now()}`);
    const wrong = (await fs.readFile(`${target.unauthorizedKey}.pub`, 'utf8')).trim().split(/\s+/);
    await fs.writeFile(known, `[127.0.0.1]:${target.port} ${wrong[0]} ${wrong[1]}\n`);
    const manager = managerFor([target.hostConfig()], known);
    await manager.connect('local');
    expect(manager.status('local')).toBe('error');
    expect(manager.error('local')).toContain('HOST KEY MISMATCH');
    await manager.shutdown();
    await fs.unlink(known).catch(() => undefined);
  });

  it('reports an authentication failure', async () => {
    const hostile = target.hostConfig('bad-auth', { auth: { type: 'key', keyPath: target.unauthorizedKey } });
    const manager = managerFor([hostile], target.knownHostsFile);
    await manager.connect('bad-auth');
    expect(manager.status('bad-auth')).toBe('auth-failed');
    expect(manager.error('bad-auth')).toMatch(/authentication failed/i);
    await manager.shutdown();
  });

  it('reads and writes files over SFTP', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const remote = path.join(os.tmpdir(), `opsh-file-${process.pid}-${Date.now()}`);
    await manager.writeFile('local', remote, 'opsh write test\n', 0o600);
    const read = await manager.readFile('local', remote, 1024);
    expect(read.content).toBe('opsh write test\n');
    expect(read.truncated).toBe(false);
    await manager.shutdown();
    await fs.unlink(remote).catch(() => undefined);
  });

  it('atomically replaces a file and preserves its mode', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const remote = path.join(os.tmpdir(), `opsh-atomic-${process.pid}-${Date.now()}`);
    try {
      await manager.writeFile('local', remote, 'before\n', 0o600);
      const before = await manager.readFile('local', remote, 1024);
      const written = await manager.writeFileAtomic('local', remote, 'after\n', {
        mode: before.mode ?? 0o600,
        expected: {
          exists: true,
          size: before.size,
          mode: before.mode ?? 0o600,
          ...(before.uid !== undefined ? { uid: before.uid } : {}),
          ...(before.gid !== undefined ? { gid: before.gid } : {}),
          ...(before.mtimeMs !== undefined ? { mtimeMs: before.mtimeMs } : {}),
          hash: createHash('sha256').update(before.content, 'utf8').digest('hex'),
        },
        backup: true,
      });
      const after = await manager.readFile('local', remote, 1024);
      expect(after.content).toBe('after\n');
      expect(after.mode).toBe(0o600);
      expect(written.backupPath).toBe(`${remote}.opsh.bak`);
      await expect(fs.readFile(`${remote}.opsh.bak`, 'utf8')).resolves.toBe('before\n');
    } finally {
      await manager.shutdown();
      await fs.unlink(remote).catch(() => undefined);
      await fs.unlink(`${remote}.opsh.bak`).catch(() => undefined);
    }
  });

  it('refuses an atomic write when the file changed after approval', async () => {
    const manager = managerFor([target.hostConfig()], target.knownHostsFile);
    await manager.connect('local');
    const remote = path.join(os.tmpdir(), `opsh-stale-${process.pid}-${Date.now()}`);
    try {
      await manager.writeFile('local', remote, 'approved\n', 0o600);
      const before = await manager.readFile('local', remote, 1024);
      await manager.writeFile('local', remote, 'changed\n', 0o600);
      await expect(
        manager.writeFileAtomic('local', remote, 'after\n', {
          mode: before.mode ?? 0o600,
          expected: {
            exists: true,
            size: before.size,
            mode: before.mode ?? 0o600,
            ...(before.uid !== undefined ? { uid: before.uid } : {}),
            ...(before.gid !== undefined ? { gid: before.gid } : {}),
            ...(before.mtimeMs !== undefined ? { mtimeMs: before.mtimeMs } : {}),
            hash: createHash('sha256').update(before.content, 'utf8').digest('hex'),
          },
          backup: true,
        }),
      ).rejects.toThrow(/changed/);
      await expect(fs.readFile(remote, 'utf8')).resolves.toBe('changed\n');
    } finally {
      await manager.shutdown();
      await fs.unlink(remote).catch(() => undefined);
      await fs.unlink(`${remote}.opsh.bak`).catch(() => undefined);
    }
  });
});
