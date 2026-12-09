import { randomBytes } from 'node:crypto';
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
  sudoPassword?: string;
  maxCaptureBytes?: number;
  signal: AbortSignal;
  /** A transport-level operation (SFTP) that replaces the SSH exec. */
  execute?: (options: ExecOptions) => Promise<ExecResult>;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface RunSupervisorOptions {
  /** Terminal records kept for inspection. Active runs are never pruned. */
  maxRetained?: number;
  now?: () => number;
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
  private readonly maxRetained: number;
  private readonly now: () => number;

  constructor(
    private readonly sessions: RunSessions,
    private readonly options: RunSupervisorOptions = {},
  ) {
    this.maxRetained = Math.max(0, options.maxRetained ?? 25);
    this.now = options.now ?? Date.now;
  }

  async run(spec: RunSpec): Promise<RunExecResult> {
    const id = newRunId();
    const record: RunRecord = {
      id,
      taskId: spec.taskId,
      host: spec.host,
      command: spec.displayCommand,
      risk: spec.risk,
      ...(spec.platform ? { platform: spec.platform } : {}),
      timeoutMs: spec.timeoutMs,
      ownerPid: process.pid,
      startedAt: this.iso(),
      status: 'starting',
    };
    this.records.set(id, record);
    this.emitStart(record);

    const execOptions: ExecOptions = {
      timeoutMs: spec.timeoutMs,
      signal: spec.signal,
      ...(spec.sudoPassword ? { sudoPassword: spec.sudoPassword } : {}),
      ...(spec.maxCaptureBytes ? { maxCaptureBytes: spec.maxCaptureBytes } : {}),
      onPid: (pid) => {
        record.pid = pid;
        if (record.status === 'starting') record.status = 'running';
        this.emitUpdate(record);
      },
      ...(spec.onStdout ? { onStdout: spec.onStdout } : {}),
      ...(spec.onStderr ? { onStderr: spec.onStderr } : {}),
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
        result = await handle.result;
      } else {
        record.status = 'running';
        result = await this.sessions.exec(spec.host, spec.command, execOptions);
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
      this.prune();
    }
  }

  get(id: RunId): RunRecord | undefined {
    return this.records.get(id);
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
      if (oldest) this.records.delete(oldest.id);
    }
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}
