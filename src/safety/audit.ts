import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { createReadStream } from 'node:fs';
import type { AuditConfig } from '../config/types.js';
import type { AuditEntry } from '../core/types.js';
import { Redactor } from './redaction.js';

export class AuditLog {
  constructor(
    private readonly config: AuditConfig,
    private readonly redactor: Redactor,
  ) {}

  get file(): string {
    return this.config.path;
  }

  async append(entry: AuditEntry): Promise<void> {
    if (!this.config.enabled) return;
    const safe = this.redactor.redactObject(entry);
    await fs.mkdir(path.dirname(this.config.path), { recursive: true });
    await fs.appendFile(this.config.path, `${JSON.stringify(safe)}\n`, { mode: 0o600 });
  }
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
