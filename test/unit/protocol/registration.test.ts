import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireDaemonLock,
  clearRegistration,
  daemonLockPath,
  ensurePrivateDir,
  readRegistration,
  registrationPath,
  writeRegistration,
} from '../../../src/protocol/registration.js';
import { PROTOCOL_VERSION, type DaemonRegistration } from '../../../src/protocol/types.js';

describe('daemon registration and lock', () => {
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-registration-'));
    vi.stubEnv('XDG_DATA_HOME', path.join(home, 'data'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  const registration = (pid: number): DaemonRegistration => ({
    protocol: PROTOCOL_VERSION,
    version: '0.0.0',
    pid,
    url: 'http://127.0.0.1:41234',
    password: 'x'.repeat(64),
    startedAt: new Date().toISOString(),
  });

  it.skipIf(process.platform === 'win32')('writes a private registration and reads it back', async () => {
    const written = registration(process.pid);
    await writeRegistration(written);
    expect(await readRegistration()).toEqual(written);
    const file = await fs.stat(registrationPath());
    const dir = await fs.stat(path.dirname(registrationPath()));
    expect(file.mode & 0o777).toBe(0o600);
    expect(dir.mode & 0o777).toBe(0o700);
  });

  it('ignores a malformed registration', async () => {
    await ensurePrivateDir(path.dirname(registrationPath()));
    await fs.writeFile(registrationPath(), JSON.stringify({ ...registration(1), password: 'short' }));
    expect(await readRegistration()).toBeUndefined();
  });

  it('clears only its own registration', async () => {
    await writeRegistration(registration(process.pid));
    await clearRegistration(process.pid + 1);
    expect(await readRegistration()).toBeDefined();
    await clearRegistration(process.pid);
    expect(await readRegistration()).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('tightens a loose daemon directory and refuses a link', async () => {
    const dir = path.join(home, 'loose');
    await fs.mkdir(dir, { mode: 0o755 });
    await fs.chmod(dir, 0o755);
    await ensurePrivateDir(dir);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
    const link = path.join(home, 'link');
    await fs.symlink(dir, link);
    await expect(ensurePrivateDir(link)).rejects.toThrow(/not a link/);
  });

  it('holds one daemon lock at a time and clears a stale one', async () => {
    const release = await acquireDaemonLock();
    await expect(acquireDaemonLock()).rejects.toThrow(/already running or starting/);
    await release();
    await expect(fs.stat(daemonLockPath())).rejects.toThrow();

    await fs.writeFile(daemonLockPath(), JSON.stringify({ pid: 999_999_999, at: 0 }));
    const again = await acquireDaemonLock();
    await again();
  });
});
