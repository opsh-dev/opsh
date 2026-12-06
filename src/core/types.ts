import type { ApprovalMode, HostConfig, RiskLevel } from '../config/types.js';

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'auth-failed'
  | 'error';

export interface HostView {
  host: HostConfig;
  status: ConnectionStatus;
  attempt: number;
  error?: string;
  lastConnectedAt?: number;
}

export type RunId = string;

/** Why a running command was stopped. */
export type RunStopReason = 'timeout' | 'cancelled' | 'killed';

/**
 * Lifecycle of one remote exec. A run exists from the moment it is registered
 * until it exits; the supervisor, not the caller's stack frame, owns it.
 */
export type RunStatus =
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'failed'
  | 'timeout'
  | 'killed'
  | 'interrupted';

export interface RunRecord {
  id: RunId;
  taskId: string;
  host: string;
  /** Redacted command, safe to persist and display. */
  command: string;
  risk: RiskLevel;
  timeoutMs: number;
  /** Process-group leader on the target, once the marker line is parsed. */
  pid?: number;
  /** Process that started the run; used to avoid reconciling a live instance's runs. */
  ownerPid: number;
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  stopReason?: RunStopReason;
  exitCode?: number | null;
  signal?: string;
  durationMs?: number;
  timedOut?: boolean;
  remoteKilled?: boolean;
  stdoutBytes?: number;
  stderrBytes?: number;
}

export interface CommandResult {
  host: string;
  command: string;
  risk: RiskLevel;
  /** Registry id for this host's exec, when the run supervisor is in use. */
  runId?: RunId;
  exitCode: number | null;
  signal?: string;
  stdout: string;
  stderr: string;
  /** True when the capture ceiling dropped bytes from this stream. */
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
  /** Total bytes seen before the capture ceiling was applied. */
  stdoutBytes?: number;
  stderrBytes?: number;
  durationMs: number;
  timedOut: boolean;
  remoteKilled: boolean;
  skipped: boolean;
  skipReason?: string;
  error?: string;
  startedAt: string;
  endedAt: string;
}

export interface ExecOptions {
  timeoutMs: number;
  sudoPassword?: string;
  signal?: AbortSignal;
  /** Hard ceiling per stream retained in memory; defaults to the SSH capture limit. */
  maxCaptureBytes?: number;
  /** Called once the remote process-group leader is known, for journaling. */
  onPid?: (pid: number) => void;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface ExecResult {
  exitCode: number | null;
  signal?: string;
  stdout: string;
  stderr: string;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
  stdoutBytes?: number;
  stderrBytes?: number;
  timedOut: boolean;
  remoteKilled: boolean;
  /** Why the run was stopped, when it was stopped rather than exiting on its own. */
  stopReason?: RunStopReason;
  durationMs: number;
}

/**
 * A started exec whose lifetime the caller owns. `stop` is idempotent and
 * resolves through `result` rather than throwing, so a cancelled command still
 * produces a normal `ExecResult` for the audit trail.
 */
export interface RunningCommand {
  readonly pid: number | undefined;
  readonly startedAt: number;
  readonly result: Promise<ExecResult>;
  stop(reason?: RunStopReason): void;
}

type ApprovalSource = 'auto' | 'user' | 'policy';

export interface ApprovalRequest {
  id: string;
  kind: 'command' | 'plan' | 'multi-host' | 'write-file' | 'sudo' | 'question' | 'runbook';
  title: string;
  detail: string;
  hosts: string[];
  risk?: RiskLevel;
  command?: string;
  diff?: string;
  options?: string[];
  defaultValue?: string;
}

export interface ApprovalDecision {
  approved: boolean;
  source: ApprovalSource;
  editedText?: string;
  answer?: string;
}

export interface Approver {
  requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
}


export interface SudoPrompt {
  getPassword(host: string, signal?: AbortSignal): Promise<string>;
  clear(host?: string): void;
}

export interface TaskPlan {
  text: string;
  status: 'proposed' | 'approved' | 'rejected' | 'edited';
}

interface ToolCallRecord {
  id: string;
  name: string;
  input: unknown;
  result?: unknown;
  error?: string;
}

export interface TaskRetryRecord {
  attempt: number;
  delayMs: number;
  at: string;
  kind: string;
  message: string;
}

export type TaskActivity =
  | { kind: 'thinking'; text: string; durationMs?: number }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; callId: string; label?: string };

export interface TaskRecord {
  id: string;
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  startedAt: string;
  endedAt?: string;
  /** Approval mode the task started with. */
  mode?: ApprovalMode;
  plan?: TaskPlan;
  commandResults: CommandResult[];
  toolCalls: ToolCallRecord[];
  /** Visible retry attempts, persisted in the task history. */
  retries?: TaskRetryRecord[];
  /** Chronological reasoning, narrative, and tool-call markers. */
  activity?: TaskActivity[];
  summary?: string;
  iterations: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  status: 'running' | 'completed' | 'cancelled' | 'failed';
}

export interface AuditEntry {
  ts: string;
  taskId: string;
  host: string;
  command: string;
  risk: RiskLevel;
  approvalSource: ApprovalSource;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  userPrompt: string;
  cwd: string;
}
