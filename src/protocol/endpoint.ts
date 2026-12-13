import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { daemonDir } from '../util/paths.js';
import type { DaemonRegistration } from './types.js';

/**
 * Where a daemon listens and how clients find it.
 *
 * The local security boundary is the filesystem: the daemon directory is
 * mode 0700 and must be owned by the current user, the registration file is
 * mode 0600, and the socket lives in a private directory. Node exposes no
 * peer-credential call for Unix sockets, so a client also proves itself with
 * the per-start token from the registration file. On Windows the named pipe's
 * default ACL is broader, so the token is the boundary there.
 */

/** Unix socket paths are limited to about 104–108 bytes depending on the OS. */
const MAX_SOCKET_PATH = 100;

export function registrationPath(): string {
  return path.join(daemonDir(), 'daemon.json');
}

export function daemonLogPath(): string {
  return path.join(daemonDir(), 'daemon.log');
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/**
 * The endpoint a new daemon should listen on. The data directory keys it, so
 * isolated environments (tests, a second XDG_DATA_HOME) get their own daemon.
 */
export function defaultEndpoint(platform: NodeJS.Platform = process.platform): string {
  const dir = daemonDir();
  if (platform === 'win32') return `\\\\.\\pipe\\opsh-${shortHash(dir)}`;
  const socket = path.join(dir, 'daemon.sock');
  if (Buffer.byteLength(socket) <= MAX_SOCKET_PATH) return socket;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return path.join(os.tmpdir(), `opsh-${uid}-${shortHash(dir)}`, 'daemon.sock');
}

/**
 * A fresh endpoint for a private server: one TUI or `opsh exec` process and
 * nobody else. It has no registration file, so no other client finds it.
 */
export function privateEndpoint(platform: NodeJS.Platform = process.platform): string {
  const id = `${process.pid}-${randomBytes(6).toString('hex')}`;
  if (platform === 'win32') return `\\\\.\\pipe\\opsh-private-${id}`;
  const dir = daemonDir();
  const socket = path.join(dir, `private-${id}.sock`);
  if (Buffer.byteLength(socket) <= MAX_SOCKET_PATH) return socket;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return path.join(os.tmpdir(), `opsh-${uid}-${shortHash(dir)}`, `private-${id}.sock`);
}

/** Remove private sockets left by processes that died without cleaning up. */
export async function removeOrphanPrivateSockets(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^private-(\d+)-[0-9a-f]+\.sock$/.exec(name);
    if (!match || isProcessAlive(Number(match[1]))) continue;
    const file = path.join(dir, name);
    const stat = await fs.lstat(file).catch(() => undefined);
    if (stat?.isSocket()) await fs.rm(file, { force: true }).catch(() => {});
  }
}

export function isNamedPipe(endpoint: string): boolean {
  return endpoint.startsWith('\\\\.\\pipe\\');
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
    endpoint: z.string().min(1).max(4_096),
    token: z.string().min(32).max(256),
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

/** Whether something accepts connections at `endpoint` within `timeoutMs`. */
export function probeEndpoint(endpoint: string, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(endpoint);
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}
