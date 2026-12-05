import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RunRecord } from '../../core/types.js';
import { runsDir } from '../../util/paths.js';
import { isTerminalStatus } from './supervisor.js';

const MAX_RECORDS = 200;
const RUN_ID = /^run_[A-Za-z0-9_]{1,80}$/;

function isRecord(value: unknown): value is RunRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<RunRecord>;
  return (
    typeof record.id === 'string' &&
    RUN_ID.test(record.id) &&
    typeof record.host === 'string' &&
    typeof record.taskId === 'string' &&
    typeof record.command === 'string' &&
    typeof record.startedAt === 'string' &&
    typeof record.status === 'string' &&
    typeof record.ownerPid === 'number'
  );
}

/** `process.kill(pid, 0)` is a liveness probe; EPERM still means the process exists. */
function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Persists run records so a crash or a closed TUI does not erase what ran.
 * Writes are atomic and serialized per run, so an exit record can never be
 * overtaken by the start record that preceded it.
 */
export class RunJournal {
  private readonly chains = new Map<string, Promise<void>>();

  constructor(private readonly dir = runsDir()) {}

  /** Record the current state of a run. Errors are swallowed: history is best effort. */
  async record(record: RunRecord): Promise<void> {
    if (!RUN_ID.test(record.id)) return;
    const previous = this.chains.get(record.id) ?? Promise.resolve();
    const next = previous
      .then(() => this.write(record))
      .catch(() => undefined)
      .finally(() => {
        if (this.chains.get(record.id) === next) this.chains.delete(record.id);
      });
    this.chains.set(record.id, next);
    await next;
  }

  async list(): Promise<RunRecord[]> {
    let files: string[];
    try {
      files = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const records = await Promise.all(
      files
        .filter((file) => file.endsWith('.json') && !file.startsWith('.'))
        .map(async (file) => {
          try {
            const parsed = JSON.parse(await fs.readFile(path.join(this.dir, file), 'utf8')) as unknown;
            return isRecord(parsed) ? parsed : undefined;
          } catch {
            return undefined;
          }
        }),
    );
    return records
      .filter((record): record is RunRecord => record !== undefined)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /**
   * Mark runs whose process is gone as interrupted. Runs owned by a live
   * process are left alone, so two opsh instances do not reconcile each other.
   */
  async reconcile(): Promise<RunRecord[]> {
    const records = await this.list();
    const changed: RunRecord[] = [];
    for (const record of records) {
      if (isTerminalStatus(record.status) || isAlive(record.ownerPid)) continue;
      const interrupted: RunRecord = {
        ...record,
        status: 'interrupted',
        endedAt: new Date().toISOString(),
      };
      await this.record(interrupted);
      changed.push(interrupted);
    }
    return changed;
  }

  /** Keep the newest records; never delete one that may still be running. */
  async prune(max = MAX_RECORDS): Promise<void> {
    const records = await this.list();
    const excess = records.length - max;
    if (excess <= 0) return;
    // `list` is newest first; remove from the oldest terminal records.
    const removable = records
      .filter((record) => isTerminalStatus(record.status))
      .reverse();
    for (const record of removable.slice(0, excess)) {
      await fs.unlink(this.pathFor(record.id)).catch(() => undefined);
    }
  }

  pathFor(id: string): string {
    if (!RUN_ID.test(id)) throw new Error(`invalid run id "${id}"`);
    return path.join(this.dir, `${id}.json`);
  }

  /** Wait for queued writes, for example before process exit. */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.chains.values()]);
  }

  private async write(record: RunRecord): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = this.pathFor(record.id);
    const tmp = path.join(
      this.dir,
      `.${record.id}.${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}.tmp`,
    );
    try {
      await fs.writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (error) {
      await fs.unlink(tmp).catch(() => undefined);
      throw error;
    }
  }
}
