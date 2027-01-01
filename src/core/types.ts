import type { ProcessIdentity } from '../util/process.js';
import type { ApprovalMode, HostConfig, RiskLevel, TargetPlatform } from '../config/types.js';
import type { PromptMention, TaskStatus } from '../schema/primitives.js';
export type { PromptMention } from '../schema/primitives.js';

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
  /** The command runs through sudo, so only root can stop it. */
  sudo?: true;
  /** Process-group leader on the target, once the marker line is parsed. */
  pid?: number;
  /** Effective target platform, when the run is remote. */
  platform?: TargetPlatform;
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
  /** True when this result only reports a command started in the background. */
  background?: boolean;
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

/** How to run sudo on a host. Without a password, the host lets the user run it without one. */
export interface SudoAccess {
  password?: string;
}

export interface ExecOptions {
  timeoutMs: number;
  /** Run through sudo. */
  sudo?: SudoAccess;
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

/** One directory entry reported over SFTP, independent of the target OS. */
export interface RemoteDirectoryEntry {
  name: string;
  longname: string;
  size: number;
  /** POSIX permission bits when the server reports them. */
  mode?: number;
  uid?: number;
  gid?: number;
  mtimeMs?: number;
  isDirectory: boolean;
  isSymbolicLink: boolean;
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

/**
 * Composable operation classes used by the capability policy. A command can
 * carry several: a sudo execution is `exec` + `priv.escalate`, and a
 * read-only command that touches a private key also carries
 * `fs.read.sensitive`. Scope and risk travel separately in the policy request.
 */
export type Capability =
  | 'read'
  | 'write'
  | 'delete'
  | 'exec'
  | 'net.egress'
  | 'priv.escalate'
  | 'fs.read.sensitive'
  | 'fs.write.critical'
  | 'local.transfer.up'
  | 'local.transfer.down';

/** Where an operation runs: the launch workspace, target hosts, or a cross-scope transfer. */
export type OperationScope = 'local' | 'remote' | 'transfer';

/** What an audit record describes. */
export type AuditAction =
  | 'read'
  | 'write'
  | 'delete'
  | 'move'
  | 'mkdir'
  | 'exec'
  | 'mcp'
  | 'upload'
  | 'download'
  | 'plan'
  | 'target'
  /** An approval answered through the daemon; `client` names who answered. */
  | 'approval';

/** The gate's outcome for one action. */
export type AuditDecision = 'allow' | 'deny' | 'ask';

export interface ApprovalRequest {
  id: string;
  kind:
    | 'command'
    | 'plan'
    | 'write-file'
    | 'read-file'
    | 'local-write'
    | 'local-read'
    | 'local-delete'
    | 'local-move'
    | 'local-mkdir'
    | 'local-exec'
    | 'mcp'
    | 'transfer'
    | 'sudo'
    | 'question'
    | 'runbook'
    | 'runbook-save';
  title: string;
  detail: string;
  hosts: string[];
  risk?: RiskLevel;
  command?: string;
  diff?: string;
  options?: string[];
  defaultValue?: string;
  /** Capabilities the policy attached to this request. */
  capabilities?: Capability[];
  /**
   * What the operator may allow ahead of time with `forTask`. For a command,
   * the changes that stop asking on these hosts for the rest of the task. For
   * a plan or a rolling runbook, the exact commands that then run once on
   * each listed host.
   */
  taskGrant?: string[];
}

export interface ApprovalDecision {
  approved: boolean;
  /** Allow the request's `taskGrant` until the task ends. Ignored without one. */
  forTask?: boolean;
  source: ApprovalSource;
  editedText?: string;
  answer?: string;
}

export interface Approver {
  requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
}


export interface SudoPrompt {
  /** Find out, without asking anyone, whether the host needs a password. */
  probe(host: string, signal?: AbortSignal): Promise<void>;
  /** How to run sudo on the host; asks the operator only when it needs a password. */
  access(host: string, signal?: AbortSignal): Promise<SudoAccess>;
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
  | {
      kind: 'tool';
      callId: string;
      label?: string;
      risk?: RiskLevel;
      detail?: string;
    };

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
}

/** Where a rolling runbook run got to, saved around every batch so `--resume` can finish it. */
export interface RolloutRecord {
  runbookId: string;
  /** Hash of the steps and variable declarations; a changed runbook cannot be resumed. */
  digest: string;
  /** Resolved non-secret variables, redacted. */
  variables: Record<string, string>;
  settings: { batches: (number | `${number}%`)[]; max_failures?: number; pause?: number };
  /** Hosts that went through every step, including those done before a resume. */
  done: string[];
  /** Hosts that dropped out, with the step that failed. */
  failed: { host: string; step: string }[];
  /** Failures of steps with `on_failure: continue`; they do not count towards the limit. */
  allowed: { host: string; step: string }[];
  /** Hosts whose batch started but was stopped before its last step. */
  partial: string[];
  notStarted: string[];
}

export interface TaskRecord {
  id: string;
  prompt: string;
  /** Workspace files and folders referenced by the prompt. */
  mentions?: PromptMention[];
  targetExpression: string;
  targetHosts: string[];
  startedAt: string;
  endedAt?: string;
  /** Time spent waiting for the operator to answer prompts, excluded from the turn time. */
  waitedMs?: number;
  /** Approval mode the task started with. */
  mode?: ApprovalMode;
  plan?: TaskPlan;
  /** SHA-256 of the approved plan text, recorded with every subsequent action. */
  planHash?: string;
  /** Operator-visible step list maintained by the model. */
  todos?: TodoItem[];
  commandResults: CommandResult[];
  toolCalls: ToolCallRecord[];
  /** Visible retry attempts, persisted in the task history. */
  retries?: TaskRetryRecord[];
  /** Progress per host, for a runbook that runs in batches. */
  rollout?: RolloutRecord;
  /** The process running the task. Only in a file saved while it runs, to tell a crash from a slow run. */
  owner?: ProcessIdentity;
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
  status: TaskStatus;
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
  /** What was acted on. Defaults to `exec` for older records. */
  action?: AuditAction;
  /** Where the action ran: workspace, target hosts, or a transfer. */
  scope?: OperationScope;
  /** Effective target platform for remote actions. */
  platform?: TargetPlatform;
  /** The gate's outcome. Every executed command is `allow`; denials and asks are recorded too. */
  decision?: AuditDecision;
  /** Classifier rule that produced the risk, when there is one. */
  rule?: string;
  /** Capability-policy rule that produced allow/deny/ask. */
  policyRule?: string;
  /** Capabilities attached by the policy at decision time. */
  capabilities?: Capability[];
  /** Approved plan hash for the task, when one exists. */
  planHash?: string;
  /** File path for read/write actions. */
  path?: string;
  /** Changes the operator allowed for the rest of the task with this answer. */
  taskGrant?: string[];
  /** Daemon client that answered an approval, for example `tui pid 4242`. */
  client?: string;
  /** Hash of the previous record, or an empty string for the first signed record. */
  prevHash?: string;
  /** SHA-256 over the unsigned record, chaining it to `prevHash`. */
  hash?: string;
}
