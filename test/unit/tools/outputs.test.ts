import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandResult } from '../../../src/core/types.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { ToolExecutor, type ToolExecutorOptions } from '../../../src/tools/executor.js';
import { readOutput } from '../../../src/tools/executor/outputs.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { targetRuntime } from '../../support/targets.js';

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-outputs-'));
  vi.stubEnv('XDG_DATA_HOME', path.join(home, 'data'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

function executor(): ToolExecutor {
  return new ToolExecutor({
    sessions: {} as ToolExecutorOptions['sessions'],
    classifier: {} as ToolExecutorOptions['classifier'],
    approvals: {} as ToolExecutorOptions['approvals'],
    audit: { append: vi.fn(async () => {}) } as never,
    redactor: new Redactor(),
    sudo: {} as ToolExecutorOptions['sudo'],
    config: {
      concurrency: 1,
      maxOutputBytes: 64 * 1024,
      maxToolResultChars: 100,
      commandTimeoutMs: 1_000,
      failFast: false,
    },
    targets: targetRuntime([]),
  });
}

function result(stdout: string, overrides: Partial<CommandResult> = {}): CommandResult {
  return {
    host: 'web-01',
    command: 'journalctl -n 1000',
    risk: 'read-only',
    exitCode: 0,
    stdout,
    stderr: '',
    durationMs: 5,
    timedOut: false,
    remoteKilled: false,
    skipped: false,
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:00.005Z',
    ...overrides,
  };
}

const context = (): ToolContext => ({ taskId: 'task-output', prompt: '' }) as ToolContext;

describe('persisted tool output', () => {
  it('persists a large result and reads it back in bounded slices', async () => {
    const tool = executor();
    const long = `${'line\n'.repeat(200)}tail\n`;
    const host = await tool.toToolHostResult(result(long), context());
    expect(host.outputId).toMatch(/^out_/);

    const first = await readOutput(tool, { id: host.outputId, max_bytes: 40 }, context());
    expect(first.ok).toBe(true);
    expect(first.results[0]?.stdout).toContain('line');
    expect(first.results[0]?.truncated).toBe(true);

    const next = await readOutput(
      tool,
      { id: host.outputId, offset: 40, max_bytes: 40 },
      context(),
    );
    expect(next.ok).toBe(true);
    expect(next.data).toMatchObject({ offset: 40, truncated: true });
  });

  it('redacts persisted output and rejects an unknown id', async () => {
    const tool = executor();
    const host = await tool.toToolHostResult(
      result(`token=supersecret\n${'log line\n'.repeat(100)}`),
      context(),
    );
    expect(host.outputId).toMatch(/^out_/);
    const read = await readOutput(tool, { id: host.outputId }, context());
    expect(read.ok).toBe(true);
    expect(read.results[0]?.stdout).not.toContain('supersecret');

    const missing = await readOutput(tool, { id: 'out_missing_123' }, context());
    expect(missing.ok).toBe(false);
    const invalid = await readOutput(tool, { id: '../daemon.json' }, context());
    expect(invalid.ok).toBe(false);
  });
});
