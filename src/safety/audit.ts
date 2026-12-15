import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { createReadStream } from 'node:fs';
import type { AuditConfig } from '../config/types.js';
import type { HookRegistry } from '../core/hooks.js';
import type { AuditEntry } from '../core/types.js';
import { Redactor } from './redaction.js';

const TAIL_BYTES = 16 * 1024;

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
 * serialized within the process, and the cached last hash is re-read whenever
 * the file size differs from what this instance last wrote, so appends by
 * another instance or process extend the chain instead of forking it. Two
 * processes appending at the same instant can still race, so the verifier
 * treats a broken chain as a signal to investigate rather than proof of local
 * tampering.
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
    const size = await fileSize(this.config.path);
    if (this.lastHash === undefined || size !== this.lastSize) {
      this.lastHash = await readLastHash(this.config.path);
    }
    const prevHash = this.lastHash;
    const safe = this.redactor.redactObject(entry);
    const record = { ...safe, prevHash };
    const hash = auditRecordHash(record);
    const line = `${JSON.stringify({ ...record, hash })}\n`;
    await fs.appendFile(this.config.path, line, { mode: 0o600 });
    this.lastHash = hash;
    this.lastSize = size + Buffer.byteLength(line, 'utf8');
    this.hooks?.emit('audit.appended', { entry: { ...record, hash } });
  }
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
