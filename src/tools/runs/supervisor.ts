import { randomBytes } from 'node:crypto';
import { CappedText } from '../../ssh/capture.js';
import type { RiskLevel, TargetPlatform } from '../../config/types.js';
import type {
  ConnectionStatus,
  ExecOptions,
  ExecResult,
  RunId,
  RunRecord,
  RunStopReason,
  RunningCommand,
  RunStatus,
  SudoAccess,
} from '../../core/types.js';

/** The slice of the SSH manager the registry needs. */
export interface RunSessions {
  status(host: string): ConnectionStatus;
  exec(host: string, command: string, options: ExecOptions): Promise<ExecResult>;
  startExec?(host: string, command: string, options: ExecOptions): Promise<RunningCommand>;
}

export interface RunSpec {
  taskId: string;
  host: string;
  /** The command as sent to the host. */
  command: string;
  /** The command as shown and persisted; callers redact it. */
  displayCommand: string;
  risk: RiskLevel;
  platform?: TargetPlatform;
  timeoutMs: number;
  /** Run through sudo. */
  sudo?: SudoAccess;
  maxCaptureBytes?: number;
  signal: AbortSignal;
  /** A transport-level operation (SFTP) that replaces the SSH exec. */
  execute?: (options: ExecOptions) => Promise<ExecResult>;
  /** Per-run redactor for retained output; falls back to the supervisor's. */
  redact?: (text: string) => string;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface RunSupervisorOptions {
  /** Terminal records kept for inspection. Active runs are never pruned. */
  maxRetained?: number;
  now?: () => number;
  /** Redact streamed output before it is retained for job_output. */
  redact?: (text: string) => string;

  onStart?: (record: RunRecord) => void;
  /** Fired when a running record gains its remote pid. */
  onUpdate?: (record: RunRecord) => void;
  onEnd?: (record: RunRecord) => void;
}

export type RunExecResult = ExecResult & { runId: RunId };

const TERMINAL: ReadonlySet<RunStatus> = new Set([
  'exited',
  'failed',
  'timeout',
  'killed',
  'interrupted',
]);

export function isTerminalStatus(status: RunStatus): boolean {
  return TERMINAL.has(status);
}

function newRunId(): RunId {
  return `run_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

/**
 * Owns every remote exec for its lifetime. Callers await `run`, but the
 * supervisor — not the caller's stack frame — holds the handle, which makes a
 * run listable, stoppable by id, and stoppable with its task.
 *
 * It is deliberately transport-agnostic: when the session layer exposes
 * `startExec`, runs are stoppable; otherwise it falls back to `exec`.
 */
export class RunSupervisor {
  private readonly records = new Map<RunId, RunRecord>();
  private readonly handles = new Map<RunId, RunningCommand>();
  private readonly outputs = new Map<RunId, { stdout: CappedText; stderr: CappedText }>();
  private readonly waiters = new Map<RunId, Array<() => void>>();
  private readonly maxRetained: number;
  private readonly now: () => number;

  constructor(
    private readonly sessions: RunSessions,
    private readonly options: RunSupervisorOptions = {},
  ) {
    this.maxRetained = Math.max(0, options.maxRetained ?? 25);
    this.now = options.now ?? Date.now;
  }

  /** Run one command and wait for it to finish. */
  run(spec: RunSpec): Promise<RunExecResult> {
    return this.start(spec).done;
  }

  /**
   * Start one command and return immediately. The supervisor owns the handle;
   * `done` resolves with the final result while `getOutput` keeps the streamed
   * output available for job_output.
   */
  start(spec: RunSpec): { runId: RunId; done: Promise<RunExecResult> } {
    const id = newRunId();
    const record: RunRecord = {
      id,
      taskId: spec.taskId,
      host: spec.host,
      command: spec.displayCommand,
      risk: spec.risk,
      ...(spec.platform ? { platform: spec.platform } : {}),
      timeoutMs: spec.timeoutMs,
      ...(spec.sudo ? { sudo: true as const } : {}),
      ownerPid: process.pid,
      startedAt: this.iso(),
      status: 'starting',
    };
    this.records.set(id, record);
    const output = { stdout: new CappedText(spec.maxCaptureBytes), stderr: new CappedText(spec.maxCaptureBytes) };
    this.outputs.set(id, output);
    this.emitStart(record);
    const done = this.execute(id, spec, record, output);
    // A background caller may never await this; keep a failed exec from
    // becoming an unhandled rejection while still rejecting for awaited runs.
    void done.catch(() => {});
    return { runId: id, done };
  }

  private async execute(
    id: RunId,
    spec: RunSpec,
    record: RunRecord,
    output: { stdout: CappedText; stderr: CappedText },
  ): Promise<RunExecResult> {
    const execOptions: ExecOptions = {
      timeoutMs: spec.timeoutMs,
      signal: spec.signal,
      ...(spec.sudo ? { sudo: spec.sudo } : {}),
      ...(spec.maxCaptureBytes ? { maxCaptureBytes: spec.maxCaptureBytes } : {}),
      onPid: (pid) => {
        record.pid = pid;
        if (record.status === 'starting') record.status = 'running';
        this.emitUpdate(record);
      },
      onStdout: (chunk) => {
        output.stdout.append((spec.redact ?? this.options.redact)?.(chunk) ?? chunk);
        spec.onStdout?.(chunk);
      },
      onStderr: (chunk) => {
        output.stderr.append((spec.redact ?? this.options.redact)?.(chunk) ?? chunk);
        spec.onStderr?.(chunk);
      },
    };

    let abortRequested = false;
    const onAbort = (): void => {
      abortRequested = true;
      this.stop(id, 'cancelled');
    };
    if (spec.signal.aborted) onAbort();
    else spec.signal.addEventListener('abort', onAbort, { once: true });

    try {
      let result: ExecResult;
      if (spec.execute) {
        record.status = 'running';
        result = await spec.execute(execOptions);
      } else if (this.sessions.startExec) {
        const handle = await this.sessions.startExec(spec.host, spec.command, execOptions);
        this.handles.set(id, handle);
        record.pid = handle.pid;
        if (record.status === 'starting') record.status = 'running';
        if (abortRequested) handle.stop('cancelled');
        else if (record.status === 'stopping') handle.stop(record.stopReason ?? 'killed');
        result = await handle.result;
      } else {
        record.status = 'running';
        result = await this.sessions.exec(spec.host, spec.command, execOptions);
      }
      if (output.stdout.totalBytes === 0 && result.stdout) {
        output.stdout.append((spec.redact ?? this.options.redact)?.(result.stdout) ?? result.stdout);
      }
      if (output.stderr.totalBytes === 0 && result.stderr) {
        output.stderr.append((spec.redact ?? this.options.redact)?.(result.stderr) ?? result.stderr);
      }
      this.complete(record, result);
      return { ...result, runId: id };
    } catch (error) {
      record.status = 'failed';
      record.endedAt = this.iso();
      throw error;
    } finally {
      spec.signal.removeEventListener('abort', onAbort);
      this.handles.delete(id);
      this.emitEnd(record);
      this.settleWaiters(id);
      this.prune();
    }
  }

  get(id: RunId): RunRecord | undefined {
    return this.records.get(id);
  }

  /** Resolve with the terminal record, or immediately when the run already ended. */
  wait(id: RunId): Promise<RunRecord | undefined> {
    const record = this.records.get(id);
    if (!record) return Promise.resolve(undefined);
    if (isTerminalStatus(record.status)) return Promise.resolve(record);
    return new Promise((resolve) => {
      const pending = this.waiters.get(id) ?? [];
      pending.push(() => resolve(record));
      this.waiters.set(id, pending);
    });
  }

  /** Retained streamed output for one run. */
  getOutput(id: RunId): { stdout: string; stderr: string; truncated: boolean } | undefined {
    const output = this.outputs.get(id);
    if (!output) return undefined;
    return {
      stdout: output.stdout.text,
      stderr: output.stderr.text,
      truncated: output.stdout.truncated || output.stderr.truncated,
    };
  }

  list(): RunRecord[] {
    return [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  activeCount(): number {
    return [...this.records.values()].filter((record) => !isTerminalStatus(record.status)).length;
  }

  /** Request a stop for one run. Returns false when it is unknown or already terminal. */
  stop(id: RunId, reason: RunStopReason = 'killed'): boolean {
    const record = this.records.get(id);
    if (!record || isTerminalStatus(record.status)) return false;
    record.status = 'stopping';
    record.stopReason = reason;
    const handle = this.handles.get(id);
    if (!handle) return false;
    handle.stop(reason);
    return true;
  }

  /** Stop every run belonging to a task, for example when its turn is cancelled. */
  stopTask(taskId: string, reason: RunStopReason = 'cancelled'): number {
    let stopped = 0;
    for (const record of this.records.values()) {
      if (record.taskId !== taskId || isTerminalStatus(record.status)) continue;
      if (this.stop(record.id, reason)) stopped++;
    }
    return stopped;
  }

  /** Stop everything and wait for the handles to settle, for orderly shutdown. */
  async drain(reason: RunStopReason = 'killed'): Promise<void> {
    const results = [...this.handles.values()].map((handle) => handle.result);
    for (const record of this.records.values()) {
      if (!isTerminalStatus(record.status)) this.stop(record.id, reason);
    }
    await Promise.allSettled(results);
  }

  private complete(record: RunRecord, result: ExecResult): void {
    record.endedAt = this.iso();
    record.exitCode = result.exitCode;
    if (result.signal) record.signal = result.signal;
    record.durationMs = result.durationMs;
    record.timedOut = result.timedOut;
    record.remoteKilled = result.remoteKilled;
    if (result.stdoutBytes !== undefined) record.stdoutBytes = result.stdoutBytes;
    if (result.stderrBytes !== undefined) record.stderrBytes = result.stderrBytes;
    if (result.stopReason) record.stopReason = result.stopReason;
    record.status =
      result.stopReason === 'cancelled'
        ? 'killed'
        : result.timedOut
          ? 'timeout'
          : result.remoteKilled
            ? 'killed'
            : result.exitCode === 0
              ? 'exited'
              : 'failed';
  }

  private emitStart(record: RunRecord): void {
    try {
      this.options.onStart?.(record);
    } catch {
      // Observers must never break the run they observe.
    }
  }

  private settleWaiters(id: RunId): void {
    const pending = this.waiters.get(id);
    if (!pending) return;
    this.waiters.delete(id);
    for (const resolve of pending) resolve();
  }

  private emitEnd(record: RunRecord): void {
    try {
      this.options.onEnd?.(record);
    } catch {
      // Observers must never break the run they observe.
    }
  }

  private emitUpdate(record: RunRecord): void {
    try {
      this.options.onUpdate?.(record);
    } catch {
      // Observers must never break the run they observe.
    }
  }

  private prune(): void {
    const terminal = [...this.records.values()]
      .filter((record) => isTerminalStatus(record.status))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    while (terminal.length > this.maxRetained) {
      const oldest = terminal.shift();
      if (oldest) {
        this.records.delete(oldest.id);
        this.outputs.delete(oldest.id);
      }
    }
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}
