import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { createReadStream } from 'node:fs';
import type { AuditConfig } from '../config/types.js';
import type { HookRegistry } from '../core/hooks.js';
import type { AuditEntry } from '../core/types.js';
import { Redactor } from './redaction.js';

const TAIL_BYTES = 16 * 1024;
/** An append holds the lock for milliseconds; an older lock was left by a crash. */
const LOCK_STALE_MS = 10_000;
/** Give up waiting after this and append unlocked: a lost record is worse than a broken link. */
const LOCK_TIMEOUT_MS = 15_000;

/**
 * SHA-256 over the unsigned record. `prevHash` is part of the hashed object, so
 * rewriting, reordering, or deleting a middle record breaks the chain.
 */
export function auditRecordHash(record: object): string {
  return createHash('sha256').update(JSON.stringify(record), 'utf8').digest('hex');
}

/**
 * Serialized appends per resolved file. Several `AuditLog` instances in one
 * process (for example one per daemon workspace) share a chain, so their
 * writes must not interleave between reading the last hash and appending.
 */
const fileWrites = new Map<string, Promise<void>>();

/**
 * Append-only JSON Lines audit log with a hash chain. Writes to one file are
 * serialized within the process and, across processes (daemon, TUI, `opsh
 * exec`), by an exclusive `<file>.lock` held while the last hash is read and
 * the record is appended. The cached last hash is re-read whenever the file
 * size differs from what this instance last wrote, so appends by another
 * instance or process extend the chain instead of forking it. With
 * `fsync: true`, each record is flushed to disk before the append resolves.
 */
export class AuditLog {
  private lastHash?: string;
  /** File size after this instance's last append; detects other writers. */
  private lastSize?: number;

  constructor(
    private readonly config: AuditConfig,
    private readonly redactor: Redactor,
    private readonly hooks?: HookRegistry,
  ) {}

  get file(): string {
    return this.config.path;
  }

  append(entry: AuditEntry): Promise<void> {
    if (!this.config.enabled) return Promise.resolve();
    const key = path.resolve(this.config.path);
    const previous = fileWrites.get(key) ?? Promise.resolve();
    const next = previous.then(() => this.appendOne(entry));
    // Keep the queue usable after a failed write; the caller still sees the error.
    fileWrites.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  private async appendOne(entry: AuditEntry): Promise<void> {
    await fs.mkdir(path.dirname(this.config.path), { recursive: true });
    await withFileLock(this.config.path, () => this.appendLocked(entry));
  }

  private async appendLocked(entry: AuditEntry): Promise<void> {
    const size = await fileSize(this.config.path);
    if (this.lastHash === undefined || size !== this.lastSize) {
      this.lastHash = await readLastHash(this.config.path);
    }
    const prevHash = this.lastHash;
    const safe = this.redactor.redactObject(entry);
    const record = { ...safe, prevHash };
    const hash = auditRecordHash(record);
    const line = `${JSON.stringify({ ...record, hash })}\n`;
    const handle = await fs.open(this.config.path, 'a', 0o600);
    try {
      await handle.appendFile(line);
      if (this.config.fsync) await handle.sync();
    } finally {
      await handle.close();
    }
    this.lastHash = hash;
    this.lastSize = size + Buffer.byteLength(line, 'utf8');
    this.hooks?.emit('audit.appended', { entry: { ...record, hash } });
  }
}

/**
 * Run `fn` while holding `<file>.lock`, created exclusively so it works the
 * same on POSIX and Windows. The lock holds the owner's pid and a random
 * token. A lock whose owner has exited or that is older than
 * `LOCK_STALE_MS` is broken; if the lock is still held after
 * `LOCK_TIMEOUT_MS`, `fn` runs anyway so no record is dropped, and
 * `opsh audit verify` reports any link that raced.
 */
export async function withFileLock<T>(
  file: string,
  fn: () => Promise<T>,
  timing: { staleMs?: number; timeoutMs?: number } = {},
): Promise<T> {
  const lock = `${file}.lock`;
  const token = `${process.pid} ${randomUUID()}\n`;
  const staleMs = timing.staleMs ?? LOCK_STALE_MS;
  const deadline = Date.now() + (timing.timeoutMs ?? LOCK_TIMEOUT_MS);
  let held = false;
  let wait = 2;
  while (!held) {
    try {
      await fs.writeFile(lock, token, { flag: 'wx', mode: 0o600 });
      held = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await breakStaleLock(lock, staleMs)) continue;
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, 50);
    }
  }
  try {
    return await fn();
  } finally {
    if (held) await releaseLock(lock, token);
  }
}

/** Remove the lock only if it is still ours. */
async function releaseLock(lock: string, token: string): Promise<void> {
  try {
    if ((await fs.readFile(lock, 'utf8')) === token) await fs.unlink(lock);
  } catch {
    // Already gone.
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when the lock is gone or was removed as stale, so the caller should retry at once. */
async function breakStaleLock(lock: string, staleMs: number): Promise<boolean> {
  let content: string;
  let modified: number;
  try {
    [content, modified] = await Promise.all([
      fs.readFile(lock, 'utf8'),
      fs.stat(lock).then((stat) => stat.mtimeMs),
    ]);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  const pid = Number.parseInt(content, 10);
  // An empty lock is being written right now; only its age can make it stale.
  const ownerGone = pid > 0 && pid !== process.pid && !processAlive(pid);
  if (!ownerGone && Date.now() - modified <= staleMs) return false;
  // Move the lock aside atomically so only one waiter breaks it.
  const aside = `${lock}.${randomUUID()}.stale`;
  try {
    await fs.rename(lock, aside);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  const moved = await fs.readFile(aside, 'utf8').catch(() => content);
  // Another waiter broke the stale lock and a new owner took it in between:
  // put the fresh lock back unless someone already holds the path.
  if (moved !== content) await fs.link(aside, lock).catch(() => undefined);
  await fs.unlink(aside).catch(() => undefined);
  return true;
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return 0;
  }
}

async function readLastHash(file: string): Promise<string> {
  try {
    const stat = await fs.stat(file);
    if (stat.size === 0) return '';
    const start = Math.max(0, stat.size - TAIL_BYTES);
    const length = stat.size - start;
    const buffer = Buffer.alloc(length);
    const handle = await fs.open(file, 'r');
    try {
      await handle.read(buffer, 0, length, start);
    } finally {
      await handle.close();
    }
    const tail = buffer.toString('utf8').split('\n').filter((line) => line.trim());
    const last = tail.at(-1);
    if (!last) return '';
    // A single audit line can exceed the tail window. Fall back to the full
    // file only when the boundary landed inside a record.
    try {
      return hashOfLine(last);
    } catch {
      const all = await fs.readFile(file, 'utf8');
      const lines = all.split('\n').filter((line) => line.trim());
      const final = lines.at(-1);
      return final ? hashOfLine(final) : '';
    }
  } catch {
    return '';
  }
}

function hashOfLine(line: string): string {
  const parsed = JSON.parse(line) as { hash?: unknown };
  return typeof parsed.hash === 'string' ? parsed.hash : '';
}

export interface AuditVerification {
  ok: boolean;
  /** Signed records verified. */
  entries: number;
  /** Older records without a hash; accepted before the first signed record. */
  legacy: number;
  errors: string[];
}

/** Verify the hash chain and report the first structural problem per line. */
export async function verifyAuditFile(file: string): Promise<AuditVerification> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, entries: 0, legacy: 0, errors: [] };
    }
    throw error;
  }

  let expectedPrev = '';
  let entries = 0;
  let legacy = 0;
  let sawHashed = false;
  const errors: string[] = [];
  const lines = text.split('\n');

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (!line) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      errors.push(`line ${index + 1}: not valid JSON`);
      continue;
    }
    if (typeof parsed.hash !== 'string') {
      legacy++;
      if (sawHashed) errors.push(`line ${index + 1}: unsigned record after signed records`);
      continue;
    }
    sawHashed = true;
    if (parsed.prevHash !== expectedPrev) {
      errors.push(`line ${index + 1}: previous hash does not match the chain`);
    }
    const { hash, ...rest } = parsed;
    if (auditRecordHash(rest) !== hash) {
      errors.push(`line ${index + 1}: hash does not match the record`);
    }
    expectedPrev = hash;
    entries++;
  }

  return { ok: errors.length === 0, entries, legacy, errors };
}

async function alignToLineStart(file: string, offset: number): Promise<number> {
  if (offset <= 0) return 0;
  const handle = await fs.open(file, 'r');
  try {
    const length = Math.min(offset, 8192);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, offset - length);
    const index = buffer.lastIndexOf(0x0a);
    return index >= 0 ? offset - length + index + 1 : 0;
  } finally {
    await handle.close();
  }
}

export async function* tailAuditFile(file: string, follow = false): AsyncGenerator<string> {
  let offset = 0;
  try {
    const stat = await fs.stat(file);
    offset = await alignToLineStart(file, Math.max(0, stat.size - 64 * 1024));
  } catch {
    if (!follow) return;
  }

  const emit = async function* (start: number): AsyncGenerator<{ line: string; end: number }> {
    const stream = createReadStream(file, { start, encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let position = start;
    for await (const line of rl) {
      position += Buffer.byteLength(line, 'utf8') + 1;
      yield { line, end: position };
    }
  };

  for await (const item of emit(offset)) {
    if (item.line.trim()) yield item.line;
    offset = item.end;
  }
  if (!follow) return;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const stat = await fs.stat(file);
      if (stat.size > offset) {
        for await (const item of emit(offset)) {
          if (item.line.trim()) yield item.line;
          offset = item.end;
        }
      }
    } catch {
      // File may be rotated; keep waiting.
    }
  }
}
