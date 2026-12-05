import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunRecord } from '../../../src/core/types.js';
import { RunJournal } from '../../../src/tools/runs/journal.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'opsh-runs-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function record(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run_test_01',
    taskId: 'task-1',
    host: 'web-01',
    command: 'echo hi',
    risk: 'read-only',
    timeoutMs: 1_000,
    ownerPid: 2_147_483_647,
    startedAt: '2026-01-01T00:00:00.000Z',
    status: 'running',
    ...overrides,
  };
}

describe('RunJournal', () => {
  it('records and lists runs', async () => {
    const journal = new RunJournal(dir);
    await journal.record(record());
    const records = await journal.list();
    expect(records).toHaveLength(1);
    expect(records[0]?.host).toBe('web-01');
  });

  it('keeps the exit record even when writes are not awaited', async () => {
    const journal = new RunJournal(dir);
    await Promise.all([
      journal.record(record({ status: 'starting' })),
      journal.record(record({ status: 'exited', exitCode: 0, endedAt: '2026-01-01T00:00:01.000Z' })),
    ]);
    const [saved] = await journal.list();
    expect(saved?.status).toBe('exited');
    expect(saved?.exitCode).toBe(0);
  });

  it('reconciles runs whose owner is gone', async () => {
    const journal = new RunJournal(dir);
    await journal.record(record({ status: 'running' }));

    const changed = await journal.reconcile();
    expect(changed).toHaveLength(1);
    const [saved] = await journal.list();
    expect(saved?.status).toBe('interrupted');
    expect(saved?.endedAt).toBeDefined();
  });

  it('leaves runs owned by a live process alone', async () => {
    const journal = new RunJournal(dir);
    await journal.record(record({ status: 'running', ownerPid: process.pid }));

    const changed = await journal.reconcile();
    expect(changed).toHaveLength(0);
    const [saved] = await journal.list();
    expect(saved?.status).toBe('running');
  });

  it('prunes terminal records but keeps the newest', async () => {
    const journal = new RunJournal(dir);
    for (let index = 0; index < 3; index++) {
      await journal.record(
        record({
          id: `run_test_0${index}`,
          status: 'exited',
          startedAt: `2026-01-0${index + 1}T00:00:00.000Z`,
        }),
      );
    }

    await journal.prune(2);
    const records = await journal.list();
    expect(records.map((entry) => entry.id)).toEqual(['run_test_02', 'run_test_01']);
  });
});
