import { createHash, randomBytes } from 'node:crypto';
import type { SFTPWrapper, Stats } from 'ssh2';
import {
  TRANSFER_CHUNK_BYTES,
  TransferGuard,
  type ApprovedUpload,
  type RemoteFileStat,
  type TransferLimits,
  type TransferSession,
} from './transfer.js';

/** Requests in flight. One at a time would be limited by the round trip, not the bandwidth. */
const WINDOW = 64;
const CLEANUP_TIMEOUT_MS = 3_000;

type Done = (error?: Error | null) => void;

const call = (run: (done: Done) => void): Promise<void> =>
  new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
const value = <T>(run: (done: (error: Error | undefined, result: T) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => run((error, result) => (error ? reject(error) : resolve(result))));

const open = (sftp: SFTPWrapper, path: string, flags: 'r' | 'wx', mode?: number): Promise<Buffer> =>
  value((done) => (mode === undefined ? sftp.open(path, flags, done) : sftp.open(path, flags, { mode }, done)));
const close = (sftp: SFTPWrapper, handle: Buffer): Promise<void> => call((done) => sftp.close(handle, done));
const fstat = (sftp: SFTPWrapper, handle: Buffer): Promise<Stats> => value((done) => sftp.fstat(handle, done));

async function lstat(sftp: SFTPWrapper, path: string): Promise<Stats | undefined> {
  try {
    return await value<Stats>((done) => sftp.lstat(path, done));
  } catch (error) {
    if ((error as { code?: unknown }).code === 2) return undefined;
    throw error;
  }
}

/** Run cleanup, but never wait long for a connection that may be dead. */
async function cleanUp(steps: (() => Promise<void>)[]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    for (const step of steps) await step().catch(() => {});
  })();
  await Promise.race([
    work,
    new Promise<void>((resolve) => (timer = setTimeout(resolve, CLEANUP_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
}

/** Write `source` to an open handle and return the size and hash of what was sent. */
async function writeAll(
  sftp: SFTPWrapper,
  handle: Buffer,
  source: AsyncIterable<Buffer>,
  guard: TransferGuard,
  onProgress?: (bytes: number) => void,
): Promise<{ size: number; hash: string }> {
  const hash = createHash('sha256');
  const pending: Promise<void>[] = [];
  let size = 0;
  for await (const chunk of source) {
    guard.check();
    if (chunk.length === 0) continue;
    hash.update(chunk);
    const position = size;
    size += chunk.length;
    const write = call((done) => sftp.write(handle, chunk, 0, chunk.length, position, done)).then(() => {
      guard.progress();
      onProgress?.(chunk.length);
    });
    write.catch(() => {});
    pending.push(write);
    if (pending.length >= WINDOW) await pending.shift();
  }
  await Promise.all(pending);
  guard.check();
  return { size, hash: hash.digest('hex') };
}

/** Read the first `size` bytes of an open handle, in order. */
async function* readAll(
  sftp: SFTPWrapper,
  handle: Buffer,
  size: number,
  guard: TransferGuard,
): AsyncGenerator<Buffer> {
  const readChunk = async (position: number, length: number): Promise<Buffer> => {
    const buffer = Buffer.allocUnsafe(length);
    for (let filled = 0; filled < length; ) {
      const count = await value<number>((done) =>
        sftp.read(handle, buffer, filled, length - filled, position + filled, (error, bytes) => done(error, bytes)),
      );
      if (!count) throw new Error('the remote file became shorter during the transfer');
      filled += count;
      guard.progress();
    }
    return buffer;
  };
  const pending: Promise<Buffer>[] = [];
  let next = 0;
  while (next < size || pending.length > 0) {
    guard.check();
    while (next < size && pending.length < WINDOW) {
      const chunk = readChunk(next, Math.min(TRANSFER_CHUNK_BYTES, size - next));
      chunk.catch(() => {});
      pending.push(chunk);
      next += TRANSFER_CHUNK_BYTES;
    }
    yield await pending.shift()!;
  }
}

/** Move `temp` over `target`. Older servers have no atomic overwrite, so the current file is put back if that fails. */
export async function renameOver(
  sftp: SFTPWrapper,
  temp: string,
  target: string,
  token: string,
): Promise<void> {
  const rename = (from: string, to: string): Promise<void> => call((done) => sftp.rename(from, to, done));
  try {
    await call((done) => sftp.ext_openssh_rename(temp, target, done));
  } catch (error) {
    // Move the current file aside, install the new one, then remove the
    // displaced copy; restore it if the install fails.
    const displaced = `${target}.opsh.${token}.old`;
    try {
      await rename(target, displaced);
      try {
        await rename(temp, target);
        await call((done) => sftp.unlink(displaced, done)).catch(() => {});
      } catch (installError) {
        await rename(displaced, target).catch(() => {});
        throw installError;
      }
    } catch {
      throw error;
    }
  }
}

function regularFile(stats: Stats | undefined, what: string): void {
  if (stats?.isSymbolicLink()) throw new Error(`refusing to replace symbolic link ${what}`);
  if (stats && !stats.isFile()) throw new Error(`${what} is not a regular file`);
}

const sameFile = (a: Stats | undefined, b: Stats | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    b.isFile() &&
    a.size === b.size &&
    a.mtime === b.mtime &&
    a.mode === b.mode &&
    a.uid === b.uid &&
    a.gid === b.gid);

async function upload(
  sftp: SFTPWrapper,
  target: string,
  source: AsyncIterable<Buffer>,
  token: string,
  posixMetadata: boolean,
  limits: TransferLimits,
  file: ApprovedUpload,
): Promise<{ backupPath?: string }> {
  const guard = new TransferGuard(limits);
  const temp = `${target}.opsh.${token}.tmp`;
  const backupTemp = `${target}.opsh.${token}.bak`;
  const backupPath = `${target}.opsh.bak`;
  const leftovers = new Set<string>();
  let handle: Buffer | undefined;
  const unlink = (path: string): Promise<void> => call((done) => sftp.unlink(path, done));
  const closeHandle = async (): Promise<void> => {
    const current = handle;
    handle = undefined;
    if (current) await close(sftp, current);
  };

  /** Create `path` with the metadata of the file it stands for. */
  const create = async (
    path: string,
    content: AsyncIterable<Buffer>,
    like: Stats | undefined,
    onProgress?: (bytes: number) => void,
  ): Promise<{ size: number; hash: string }> => {
    guard.check();
    const mode = like ? like.mode & 0o777 : 0o644;
    leftovers.add(path);
    handle = await open(sftp, path, 'wx', mode);
    const sent = await writeAll(sftp, handle, content, guard, onProgress);
    if (posixMetadata) {
      await call((done) => sftp.chmod(path, mode, done));
      const created = await fstat(sftp, handle);
      if (like && (created.uid !== like.uid || created.gid !== like.gid)) {
        await call((done) => sftp.chown(path, like.uid, like.gid, done));
      }
    }
    await value((done) => sftp.ext_openssh_fsync(handle!, done)).catch(() => {});
    const { size } = await fstat(sftp, handle);
    if (size !== sent.size) throw new Error(`only ${size} of ${sent.size} bytes were stored`);
    await closeHandle();
    return sent;
  };

  const backUp = async (previous: Stats): Promise<void> => {
    regularFile(await lstat(sftp, backupPath), backupPath);
    guard.check();
    leftovers.add(backupTemp);
    try {
      // The replaced file itself becomes the backup, so nothing is copied.
      await call((done) => sftp.ext_openssh_hardlink(target, backupTemp, done));
    } catch {
      guard.check();
      const current = await open(sftp, target, 'r');
      try {
        await create(backupTemp, readAll(sftp, current, previous.size, guard), previous);
      } finally {
        await close(sftp, current).catch(() => {});
      }
    }
  };

  const work = (async () => {
    const previous = await lstat(sftp, target);
    regularFile(previous, target);
    const sent = await create(temp, source, previous, file.onProgress);
    if (sent.size !== file.size || sent.hash !== file.hash) {
      throw new Error('the local file changed after it was approved');
    }
    if (previous) await backUp(previous);
    if (!sameFile(previous, await lstat(sftp, target))) {
      throw new Error(`${target} changed during the upload`);
    }
    guard.commit();
    if (!previous) {
      await call((done) => sftp.rename(temp, target, done));
      leftovers.delete(temp);
      return {};
    }
    await renameOver(sftp, temp, target, token);
    leftovers.delete(temp);
    if (await lstat(sftp, backupPath)) await renameOver(sftp, backupTemp, backupPath, `${token}.bak`);
    else await call((done) => sftp.rename(backupTemp, backupPath, done));
    return { backupPath };
  })();
  try {
    return await guard.run(work);
  } finally {
    await cleanUp([closeHandle, ...[...leftovers].map((path) => () => unlink(path))]);
  }
}

/** Follows links, as reads do. */
async function stat(
  sftp: SFTPWrapper,
  path: string,
  limits: TransferLimits,
): Promise<RemoteFileStat> {
  const stats = await new TransferGuard(limits).run(value<Stats>((done) => sftp.stat(path, done)));
  if (!stats.isFile()) throw new Error(`${path} is not a regular file`);
  return { size: stats.size, mtimeMs: stats.mtime * 1000 };
}

async function download(
  sftp: SFTPWrapper,
  path: string,
  approved: RemoteFileStat,
  write: (chunk: Buffer) => Promise<void>,
  limits: TransferLimits,
  onProgress?: (bytes: number) => void,
): Promise<{ changed: boolean }> {
  const guard = new TransferGuard(limits);
  let handle: Buffer | undefined;
  const work = (async () => {
    handle = await open(sftp, path, 'r');
    const before = await fstat(sftp, handle);
    if (!before.isFile()) throw new Error(`${path} is not a regular file`);
    if (before.size < approved.size) throw new Error(`${path} became shorter during approval`);
    for await (const chunk of readAll(sftp, handle, approved.size, guard)) {
      await write(chunk);
      guard.check();
      onProgress?.(chunk.length);
    }
    const after = await fstat(sftp, handle);
    return { changed: after.size !== approved.size || after.mtime * 1000 !== approved.mtimeMs };
  })();
  try {
    return await guard.run(work);
  } finally {
    if (handle) await cleanUp([() => close(sftp, handle!)]);
  }
}

/** Transfers as the login user. */
export class SftpTransfers implements TransferSession {
  constructor(
    private readonly sftp: SFTPWrapper,
    /** Turns a path of the target platform into one SFTP understands. */
    private readonly sftpPath: (path: string) => string,
    private readonly posixMetadata: boolean,
    private readonly limits: TransferLimits,
  ) {}

  stat(path: string): Promise<RemoteFileStat> {
    return stat(this.sftp, this.sftpPath(path), this.limits);
  }

  upload(
    path: string,
    source: AsyncIterable<Buffer>,
    file: ApprovedUpload,
  ): Promise<{ backupPath?: string }> {
    const token = `${process.pid}.${randomBytes(4).toString('hex')}`;
    return upload(this.sftp, this.sftpPath(path), source, token, this.posixMetadata, this.limits, file);
  }

  download(
    path: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    onProgress?: (bytes: number) => void,
  ): Promise<{ changed: boolean }> {
    return download(this.sftp, this.sftpPath(path), approved, write, this.limits, onProgress);
  }

  close(): void {
    this.sftp.end();
  }
}
