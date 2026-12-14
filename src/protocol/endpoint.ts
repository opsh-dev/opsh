import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { daemonDir } from '../util/paths.js';
import { UserError } from '../util/errors.js';
import type { DaemonRegistration } from './types.js';

/**
 * Where a daemon registers and how clients find it.
 *
 * The local security boundary is the filesystem: the daemon directory is mode
 * 0700 and must be owned by the current user, while the registration file is
 * mode 0600. The daemon listens on a loopback HTTP port and every request must
 * carry the 256-bit per-start password from that file. Unlike a Unix socket,
 * a TCP port has no peer-credential check, so the password is the boundary.
 */

export function registrationPath(): string {
  return path.join(daemonDir(), 'daemon.json');
}

export function daemonLogPath(): string {
  return path.join(daemonDir(), 'daemon.log');
}

/** Held while a shared daemon is starting or running, so two starts cannot race. */
export function daemonLockPath(): string {
  return path.join(daemonDir(), 'daemon.lock');
}

/**
 * Create `dir` with mode 0700, or verify an existing one: a real directory,
 * not a symlink, owned by this user, with no group or other access. A
 * directory with loose permissions that this user owns is tightened; one owned
 * by another user is refused.
 */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`opsh: ${dir} must be a directory, not a link`);
  }
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`opsh: ${dir} is owned by uid ${stat.uid}, not by you (uid ${uid}); refusing to use it`);
  }
  if ((stat.mode & 0o077) !== 0) await fs.chmod(dir, 0o700);
}

const registrationSchema = z
  .object({
    protocol: z.number().int(),
    version: z.string().max(64),
    pid: z.number().int().positive(),
    url: z.string().min(1).max(4_096),
    password: z.string().min(32).max(256),
    startedAt: z.string().max(64),
  })
  .strict();

/** Write the registration atomically with mode 0600. */
export async function writeRegistration(registration: DaemonRegistration): Promise<void> {
  await ensurePrivateDir(daemonDir());
  const file = registrationPath();
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(registration, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temp, file);
}

/**
 * Read the registration, or `undefined` when there is none or it cannot be
 * trusted: unreadable, malformed, or (on POSIX) not owned by this user.
 */
export async function readRegistration(): Promise<DaemonRegistration | undefined> {
  const file = registrationPath();
  try {
    if (process.platform !== 'win32') {
      const stat = await fs.lstat(file);
      const uid = process.getuid?.();
      if (!stat.isFile() || (uid !== undefined && stat.uid !== uid)) return undefined;
    }
    const parsed = registrationSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Remove the registration if it still names `pid`, so a newer daemon's file survives. */
export async function clearRegistration(pid: number): Promise<void> {
  const current = await readRegistration();
  if (current && current.pid !== pid) return;
  await fs.rm(registrationPath(), { force: true });
}

/** `process.kill(pid, 0)` is a liveness probe; EPERM still means the process exists. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockFile {
  pid: number;
  at: number;
}

async function readLock(): Promise<LockFile | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(daemonLockPath(), 'utf8')) as Partial<LockFile>;
    return Number.isInteger(parsed.pid) && parsed.pid! > 0 ? { pid: parsed.pid!, at: Number(parsed.at) || 0 } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Claim the shared daemon slot. The lock is created exclusively, so two
 * processes starting at the same time cannot both listen and overwrite each
 * other's registration. A lock left by a dead process is removed.
 */
export async function acquireDaemonLock(): Promise<() => Promise<void>> {
  await ensurePrivateDir(daemonDir());
  const file = daemonLockPath();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(file, 'wx', 0o600);
      try {
        await handle.writeFile(`${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);
      } finally {
        await handle.close();
      }
      return async () => {
        const current = await readLock();
        if (current?.pid === process.pid) await fs.rm(file, { force: true }).catch(() => {});
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const lock = await readLock();
      if (lock && isProcessAlive(lock.pid)) {
        throw new UserError(`opsh: a daemon is already running or starting (pid ${lock.pid})`);
      }
      await fs.rm(file, { force: true }).catch(() => {});
    }
  }
  throw new UserError('opsh: could not acquire the daemon lock');
}
