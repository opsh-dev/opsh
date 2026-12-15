import { describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../../../src/core/types.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { jobOutput, jobStop, jobWait, listJobs } from '../../../src/tools/executor/jobs.js';
import type { ToolRuntime } from '../../../src/tools/executor/runtime.js';
import type { ToolContext, ToolResult } from '../../../src/tools/executor/types.js';

function record(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run_test_job',
    taskId: 'task-a',
    host: 'web-01',
    command: 'tail -f /var/log/app.log',
    risk: 'read-only',
    timeoutMs: 60_000,
    ownerPid: process.pid,
    startedAt: new Date().toISOString(),
    status: 'running',
    ...overrides,
  };
}

function runtime(
  recordValue: RunRecord,
  wait: () => Promise<RunRecord | undefined> = async () => recordValue,
): {
  runtime: ToolRuntime;
  stop: ReturnType<typeof vi.fn>;
  audit: ReturnType<typeof vi.fn>;
} {
  const stop = vi.fn(() => true);
  const audit = vi.fn(async () => {});
  return {
    runtime: {
      runs: {
        list: () => [recordValue],
        get: (id: string) => (id === recordValue.id ? recordValue : undefined),
        getOutput: () => ({ stdout: 'line one\nline two\n', stderr: 'error', truncated: false }),
        stop,
        wait: vi.fn(async (_id: string) => wait()),
      },
      options: {
        redactor: new Redactor(),
        config: { maxOutputBytes: 1_000 },
        cwd: '/tmp',
      },
      writeAudit: audit,
      blockedResult: (tool: string, blocked: string[], reason: string): ToolResult => ({
        tool,
        ok: false,
        summary: reason,
        results: blocked.map((host) => ({
          host,
          status: 'blocked',
          exitCode: null,
          durationMs: 0,
          stdout: '',
          stderr: '',
          skippedReason: reason,
        })),
      }),
    } as unknown as ToolRuntime,
    stop,
    audit,
  };
}

const context = (taskId = 'task-a'): ToolContext =>
  ({ taskId, prompt: 'follow logs', signal: new AbortController().signal }) as ToolContext;

describe('job tools', () => {
  it('waits for a job and returns its final status and output', async () => {
    const done = record({ status: 'exited', exitCode: 0, durationMs: 150 });
    const { runtime: tool, audit } = runtime(done);
    const result = await jobWait(tool, { id: 'run_test_job' }, context());
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('exited');
    expect(result.results[0]?.stdout).toContain('line one');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ rule: 'job.wait' }));
  });

  it('reports a failed job as a failed wait', async () => {
    const done = record({ status: 'failed', exitCode: 2, durationMs: 50 });
    const { runtime: tool } = runtime(done);
    const result = await jobWait(tool, { id: 'run_test_job' }, context());
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('failed');
    expect(result.results[0]?.status).toBe('failed');
  });

  it('returns while the job is still running when the wait times out', async () => {
    vi.useFakeTimers();
    try {
      const stillRunning = runtime(record(), () => new Promise<RunRecord | undefined>(() => {}));
      const pending = jobWait(stillRunning.runtime, { id: 'run_test_job', timeout: 1 }, context());
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await pending;
      expect(result.ok).toBe(true);
      expect(result.summary).toContain('still running after 1s');
      expect(result.data).toMatchObject({ timedOut: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a wait when the task signal aborts', async () => {
    const { runtime: tool } = runtime(record(), () => new Promise<RunRecord | undefined>(() => {}));
    const controller = new AbortController();
    controller.abort();
    const result = await jobWait(
      tool,
      { id: 'run_test_job' },
      { ...context(), signal: controller.signal } as ToolContext,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Cancelled');
  });

  it('lists active jobs', () => {
    const { runtime: tool } = runtime(record());
    const result = listJobs(tool, {}, context());
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toContain('run_test_job');
    expect(result.results[0]?.stdout).toContain('tail -f');
  });

  it('reads a bounded output slice and audits it', async () => {
    const { runtime: tool, audit } = runtime(record());
    const result = await jobOutput(tool, { id: 'run_test_job', max_bytes: 8 }, context());
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toBe('line one');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ rule: 'job.read', host: 'web-01' }));
  });

  it('stops a job owned by this task and refuses another task', async () => {
    const own = runtime(record());
    const stopped = await jobStop(own.runtime, { id: 'run_test_job' }, context());
    expect(stopped.ok).toBe(true);
    expect(own.stop).toHaveBeenCalledWith('run_test_job', 'cancelled');

    const other = runtime(record({ taskId: 'task-b' }));
    const refused = await jobStop(other.runtime, { id: 'run_test_job' }, context('task-a'));
    expect(refused.ok).toBe(false);
    expect(other.stop).not.toHaveBeenCalled();
  });
});
