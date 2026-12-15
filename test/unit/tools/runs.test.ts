import { describe, expect, it } from 'vitest';
import type { ExecResult, RunRecord, RunStopReason, RunningCommand } from '../../../src/core/types.js';
import {
  RunSupervisor,
  type RunSessions,
  type RunSpec,
} from '../../../src/tools/runs/supervisor.js';

function execResult(overrides: Partial<ExecResult> = {}): ExecResult {
  return {
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
    remoteKilled: false,
    durationMs: 5,
    ...overrides,
  };
}

class FakeHandle implements RunningCommand {
  readonly pid = 4242;
  readonly startedAt = Date.now();
  readonly result: Promise<ExecResult>;
  stopReason?: RunStopReason;
  private resolveResult!: (result: ExecResult) => void;

  constructor() {
    this.result = new Promise<ExecResult>((resolve) => {
      this.resolveResult = resolve;
    });
  }

  stop(reason: RunStopReason = 'killed'): void {
    if (this.stopReason) return;
    this.stopReason = reason;
    this.resolveResult(
      execResult({
        exitCode: null,
        timedOut: reason === 'timeout',
        remoteKilled: true,
        stopReason: reason,
      }),
    );
  }

  finish(result: ExecResult = execResult()): void {
    this.resolveResult(result);
  }
}

function sessions(handles: FakeHandle[] = []): RunSessions {
  return {
    status: () => 'connected',
    exec: async () => execResult(),
    startExec: async (_host, _command, options) => {
      const handle = new FakeHandle();
      handles.push(handle);
      options.onPid?.(4242);
      return handle;
    },
  };
}

function spec(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    taskId: 'task-1',
    host: 'web-01',
    command: 'echo hi',
    displayCommand: 'echo hi',
    risk: 'read-only',
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('RunSupervisor', () => {
  it('returns a run id and records a successful exit', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const running = supervisor.run(spec());
    await flush();
    handles[0]!.finish(execResult({ stdout: 'hi' }));

    const result = await running;
    expect(result.runId).toMatch(/^run_/);
    expect(result.stdout).toBe('hi');
    const record = supervisor.get(result.runId);
    expect(record?.status).toBe('exited');
    expect(record?.pid).toBe(4242);
    expect(record?.exitCode).toBe(0);
  });

  it('records the pid when the remote marker arrives', async () => {
    const handles: FakeHandle[] = [];
    const updates: RunRecord[] = [];
    const supervisor = new RunSupervisor(sessions(handles), {
      onUpdate: (record) => updates.push({ ...record }),
    });
    const running = supervisor.run(spec());
    await flush();

    expect(updates.at(-1)?.pid).toBe(4242);
    expect(updates.at(-1)?.status).toBe('running');
    handles[0]!.finish();
    await running;
  });

  it('stops one run by id', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const running = supervisor.run(spec());
    await flush();
    const id = supervisor.list()[0]!.id;

    expect(supervisor.stop(id)).toBe(true);
    const result = await running;
    expect(handles[0]!.stopReason).toBe('killed');
    expect(result.stopReason).toBe('killed');
    expect(supervisor.get(id)?.status).toBe('killed');
  });

  it('stops a run when its task signal aborts', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const controller = new AbortController();
    const running = supervisor.run(spec({ signal: controller.signal }));
    await flush();

    controller.abort();
    const result = await running;
    expect(handles[0]!.stopReason).toBe('cancelled');
    expect(result.stopReason).toBe('cancelled');
    expect(supervisor.list()[0]?.status).toBe('killed');
  });

  it('stops only the runs belonging to a task', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const first = supervisor.run(spec({ taskId: 'a' }));
    const second = supervisor.run(spec({ taskId: 'b' }));
    await flush();

    expect(supervisor.stopTask('a')).toBe(1);
    await first;
    expect(supervisor.stopTask('b')).toBe(1);
    await second;
    expect(handles.map((handle) => handle.stopReason)).toEqual(['cancelled', 'cancelled']);
  });

  it('keeps a bounded number of terminal records', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles), { maxRetained: 1 });
    for (let index = 0; index < 3; index++) {
      const running = supervisor.run(spec());
      await flush();
      handles[index]!.finish();
      await running;
    }

    expect(supervisor.list()).toHaveLength(1);
  });

  it('drains active runs', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const running = supervisor.run(spec());
    await flush();

    await supervisor.drain();
    await running;
    expect(handles[0]!.stopReason).toBe('killed');
    expect(supervisor.activeCount()).toBe(0);
  });

  it('starts a background run, retains redacted output, and settles later', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(
      {
        status: () => 'connected',
        exec: async () => execResult(),
        startExec: async (_host, _command, options) => {
          const handle = new FakeHandle();
          handles.push(handle);
          options.onPid?.(4242);
          options.onStdout?.('secret output\n');
          options.onStderr?.('secret error\n');
          return handle;
        },
      },
      { redact: (text) => text.replaceAll('secret', '[redacted]') },
    );

    const started = supervisor.start(spec());
    await flush();
    expect(started.runId).toMatch(/^run_/);
    expect(supervisor.activeCount()).toBe(1);
    expect(supervisor.getOutput(started.runId)).toMatchObject({
      stdout: expect.stringContaining('[redacted] output'),
      stderr: expect.stringContaining('[redacted] error'),
    });

    handles[0]!.finish(execResult({ stdout: 'fallback' }));
    const result = await started.done;
    expect(result.runId).toBe(started.runId);
    expect(supervisor.get(started.runId)?.status).toBe('exited');
  });

  it('resolves wait when a background run becomes terminal', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const started = supervisor.start(spec());
    await flush();

    let settled = false;
    const waiting = supervisor.wait(started.runId).then((record) => {
      settled = true;
      return record;
    });
    await flush();
    expect(settled).toBe(false);
    handles[0]!.finish(execResult({ stdout: 'done' }));
    const record = await waiting;
    expect(settled).toBe(true);
    expect(record?.status).toBe('exited');
    await expect(supervisor.wait(started.runId)).resolves.toMatchObject({ status: 'exited' });
  });

  it('stops a background run requested before its handle exists', async () => {
    const handles: FakeHandle[] = [];
    const supervisor = new RunSupervisor(sessions(handles));
    const started = supervisor.start(spec());
    expect(supervisor.stop(started.runId, 'cancelled')).toBe(false);
    await flush();
    expect(handles[0]!.stopReason).toBe('cancelled');
    await started.done;
    expect(supervisor.get(started.runId)?.status).toBe('killed');
  });

  it('falls back to exec when the session layer has no startExec', async () => {
    const supervisor = new RunSupervisor({
      status: () => 'connected',
      exec: async () => execResult({ stdout: 'fallback' }),
    });

    const result = await supervisor.run(spec());
    expect(result.stdout).toBe('fallback');
    expect(supervisor.get(result.runId)?.status).toBe('exited');
  });
});
