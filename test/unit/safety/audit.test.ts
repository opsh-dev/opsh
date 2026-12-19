import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntry } from '../../../src/core/types.js';
import { AuditLog, verifyAuditFile, withFileLock } from '../../../src/safety/audit.js';
import { Redactor } from '../../../src/safety/redaction.js';

const dirs: string[] = [];

async function tempAudit(): Promise<{ dir: string; file: string; log: AuditLog }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-audit-'));
  dirs.push(dir);
  const file = path.join(dir, 'audit.jsonl');
  return { dir, file, log: new AuditLog({ enabled: true, path: file }, new Redactor()) };
}

function entry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    ts: '2026-12-07T00:00:00.000Z',
    taskId: 'task-1',
    host: 'web-01',
    command: 'uptime',
    risk: 'read-only',
    approvalSource: 'auto',
    exitCode: 0,
    durationMs: 3,
    timedOut: false,
    userPrompt: 'check uptime',
    cwd: '/tmp',
    action: 'exec',
    decision: 'allow',
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('audit hash chain', () => {
  it('chains records and verifies an intact log', async () => {
    const { file, log } = await tempAudit();
    await log.append(entry());
    await log.append(entry({ command: 'df -h' }));

    const result = await verifyAuditFile(file);
    expect(result).toMatchObject({ ok: true, entries: 2, legacy: 0, errors: [] });

    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
    const first = JSON.parse(lines[0]!) as { hash: string; prevHash: string };
    const second = JSON.parse(lines[1]!) as { hash: string; prevHash: string };
    expect(first.prevHash).toBe('');
    expect(second.prevHash).toBe(first.hash);
    expect(second.hash).not.toBe(first.hash);
  });

  it('detects a modified record', async () => {
    const { file, log } = await tempAudit();
    await log.append(entry());
    await log.append(entry({ command: 'df -h' }));

    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
    const tampered = JSON.parse(lines[0]!) as Record<string, unknown>;
    tampered.host = 'db-01';
    await fs.writeFile(file, `${lines[0] ? JSON.stringify(tampered) : ''}\n${lines[1]}\n`);

    const result = await verifyAuditFile(file);
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('line 1: hash does not match the record');
  });

  it('accepts legacy unsigned records before the chain starts', async () => {
    const { file, log } = await tempAudit();
    await fs.writeFile(file, `${JSON.stringify({ ts: '2025-01-01T00:00:00.000Z', host: 'web-01' })}\n`);
    await log.append(entry());

    const result = await verifyAuditFile(file);
    expect(result).toMatchObject({ ok: true, entries: 1, legacy: 1 });
  });

  it('records denials, reads, and writes with their decision and capabilities', async () => {
    const { file, log } = await tempAudit();
    await log.append(
      entry({
        command: 'rm -rf /tmp/x',
        risk: 'destructive',
        approvalSource: 'policy',
        exitCode: null,
        decision: 'deny',
        policyRule: 'exec.destroy.ask',
        capabilities: ['exec'],
      }),
    );
    const text = await fs.readFile(file, 'utf8');
    expect(text).toContain('"decision":"deny"');
    expect(text).toContain('"policyRule":"exec.destroy.ask"');
    expect(text).toContain('"capabilities":["exec"]');
    expect((await verifyAuditFile(file)).ok).toBe(true);
  });

  it('keeps one chain when several writers share the log', async () => {
    const { file, log } = await tempAudit();
    // The daemon and a TUI or exec process each hold their own AuditLog.
    const other = new AuditLog({ enabled: true, path: file }, new Redactor());
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? log : other).append(entry({ command: `cmd ${index}` })),
      ),
    );
    await log.append(entry({ command: 'after' }));
    await other.append(entry({ command: 'last' }));
    const result = await verifyAuditFile(file);
    expect(result.errors).toEqual([]);
    expect(result).toMatchObject({ ok: true, entries: 22 });
  });

  it('reports a missing log as an empty, valid chain', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-audit-'));
    dirs.push(dir);
    await expect(verifyAuditFile(path.join(dir, 'missing.jsonl'))).resolves.toMatchObject({
      ok: true,
      entries: 0,
    });
  });
});

describe('audit file lock', () => {
  const writer = fileURLToPath(new URL('../../support/auditWriter.ts', import.meta.url));

  it('keeps one chain when separate processes append at the same time', async () => {
    const { file } = await tempAudit();
    const run = promisify(execFile);
    await Promise.all(
      ['a', 'b', 'c', 'd'].map((name) =>
        run(process.execPath, ['--import', 'tsx', writer, file, name, '25'], { timeout: 60_000 }),
      ),
    );
    const result = await verifyAuditFile(file);
    expect(result.errors).toEqual([]);
    expect(result).toMatchObject({ ok: true, entries: 100 });
    await expect(fs.access(`${file}.lock`)).rejects.toThrow();
  }, 90_000);

  it('removes its lock after an append, also when the append fails', async () => {
    const { file, log } = await tempAudit();
    await log.append(entry());
    await expect(fs.access(`${file}.lock`)).rejects.toThrow();
    await expect(withFileLock(file, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(fs.access(`${file}.lock`)).rejects.toThrow();
  });

  it('breaks a lock whose owner has exited', async () => {
    const { file, log } = await tempAudit();
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await fs.writeFile(`${file}.lock`, `${dead} stale\n`);
    await log.append(entry());
    expect((await verifyAuditFile(file)).entries).toBe(1);
    await expect(fs.access(`${file}.lock`)).rejects.toThrow();
  });

  it('breaks a lock older than the stale age even if its pid is alive', async () => {
    const { file } = await tempAudit();
    await fs.writeFile(`${file}.lock`, `${process.ppid} old\n`);
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(`${file}.lock`, old, old);
    await expect(withFileLock(file, async () => 'ran', { staleMs: 1_000, timeoutMs: 5_000 })).resolves.toBe('ran');
    await expect(fs.access(`${file}.lock`)).rejects.toThrow();
  });

  it('waits for a live lock, and appends anyway after the timeout without removing it', async () => {
    const { file } = await tempAudit();
    const foreign = `${process.ppid} live\n`;
    await fs.writeFile(`${file}.lock`, foreign);
    const started = Date.now();
    await expect(withFileLock(file, async () => 'ran', { staleMs: 60_000, timeoutMs: 200 })).resolves.toBe('ran');
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    expect(await fs.readFile(`${file}.lock`, 'utf8')).toBe(foreign);
  });

  it('still times out when a stale lock cannot be renamed', async () => {
    const { file } = await tempAudit();
    const foreign = `${process.ppid} old\n`;
    await fs.writeFile(`${file}.lock`, foreign);
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(`${file}.lock`, old, old);
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(
      Object.assign(new Error('denied'), { code: 'EACCES' }),
    );
    try {
      const started = Date.now();
      await expect(
        withFileLock(file, async () => 'ran', { staleMs: 1_000, timeoutMs: 100 }),
      ).resolves.toBe('ran');
      expect(Date.now() - started).toBeGreaterThanOrEqual(100);
      expect(await fs.readFile(`${file}.lock`, 'utf8')).toBe(foreign);
    } finally {
      rename.mockRestore();
    }
  });

  it('runs a waiting writer as soon as the holder releases', async () => {
    const { file } = await tempAudit();
    const order: string[] = [];
    let release!: () => void;
    const holding = withFileLock(file, () => {
      order.push('first');
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const waiting = withFileLock(file, async () => {
      order.push('second');
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual(['first']);
    release();
    await Promise.all([holding, waiting]);
    expect(order).toEqual(['first', 'second']);
  });

  it('flushes each record when fsync is on', async () => {
    const { file } = await tempAudit();
    const realOpen = fs.open;
    let syncCalls = 0;
    const open = vi.spyOn(fs, 'open').mockImplementation((async (...args: unknown[]) => {
      const handle = await (realOpen as (...input: unknown[]) => Promise<object>)(...args);
      Object.defineProperty(handle, 'sync', {
        value: async () => {
          syncCalls += 1;
        },
      });
      return handle;
    }) as unknown as typeof fs.open);
    try {
      const log = new AuditLog({ enabled: true, path: file, fsync: true }, new Redactor());
      await log.append(entry());
      await log.append(entry({ command: 'df -h' }));
      expect(syncCalls).toBe(2);
      expect(await verifyAuditFile(file)).toMatchObject({ ok: true, entries: 2 });
    } finally {
      open.mockRestore();
    }
  });
});
