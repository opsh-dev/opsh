import type { RiskLevel } from '../../config/types.js';
import type { HookRegistry } from '../../core/hooks.js';
import type { TargetRuntime } from '../../core/targetRuntime.js';
import type { Workspace } from '../../core/workspace.js';
import type { SkillDefinition } from '../../schema/context.js';
import type {
  CommandResult,
  ConnectionStatus,
  ExecOptions,
  ExecResult,
  RemoteDirectoryEntry,
  RunId,
  RunningCommand,
  SudoAccess,
  SudoPrompt,
  TaskPlan,
} from '../../core/types.js';
import type { ApprovalManager } from '../../safety/approval.js';
import type { EgressOptions } from '../../safety/egress.js';
import type { AuditLog } from '../../safety/audit.js';
import type { Redactor } from '../../safety/redaction.js';
import type { RiskClassifier } from '../../safety/risk.js';
import type { RemoteFileStat, TransferLimits, UploadOptions } from '../../ssh/sftpTransfer.js';
import type { RunSupervisor } from '../runs/supervisor.js';
import type { McpManager } from '../mcp/manager.js';

export interface RemoteFileInfo {
  content: string;
  truncated: boolean;
  size: number;
  /** Permission bits when the server reports them. */
  mode?: number;
  uid?: number;
  gid?: number;
  mtimeMs?: number;
}

export interface RemoteFileSnapshot {
  exists: boolean;
  size: number;
  mode: number;
  uid?: number;
  gid?: number;
  mtimeMs?: number;
  /** SHA-256 of the full content that was approved. */
  hash: string;
}

export interface AtomicWriteOptions {
  mode: number;
  expected: RemoteFileSnapshot;
  /** Keep a `.opsh.bak` copy of the previous file. */
  backup: boolean;
  timeoutMs?: number;
  /** Replace the file as root. */
  sudo?: SudoAccess;
}

export interface AtomicWriteResult {
  backupPath?: string;
}

interface RemoteSessions {
  status(host: string): ConnectionStatus;
  exec(host: string, command: string, options: ExecOptions): Promise<ExecResult>;
  /** Optional: when present, commands become stoppable run handles. */
  startExec?(host: string, command: string, options: ExecOptions): Promise<RunningCommand>;
  readFile(host: string, path: string, maxBytes: number, timeoutMs?: number, offset?: number): Promise<RemoteFileInfo>;
  writeFile(host: string, path: string, content: string, mode?: number, timeoutMs?: number): Promise<void>;
  writeFileAtomic(
    host: string,
    path: string,
    content: string,
    options: AtomicWriteOptions,
  ): Promise<AtomicWriteResult>;
  /** Whole text file read through sudo, undefined when missing; absent on transports without sudo. */
  readFileWithSudo?(
    host: string,
    path: string,
    maxBytes: number,
    sudo: SudoAccess,
    timeoutMs?: number,
  ): Promise<Omit<RemoteFileInfo, 'truncated'> | undefined>;
  /** Streaming transfers of any content; absent on transports without them. */
  statFile?(host: string, path: string, limits: TransferLimits): Promise<RemoteFileStat>;
  uploadFile?(
    host: string,
    path: string,
    source: AsyncIterable<Buffer>,
    options: UploadOptions,
  ): Promise<AtomicWriteResult>;
  downloadFile?(
    host: string,
    path: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    limits: TransferLimits,
  ): Promise<{ changed: boolean }>;
  /** SFTP directory listing; absent on transports that cannot list. */
  listDirectory?(host: string, path: string, timeoutMs?: number): Promise<RemoteDirectoryEntry[]>;
  deletePath?(host: string, path: string, recursive: boolean, timeoutMs?: number): Promise<void>;
  movePath?(host: string, from: string, to: string, timeoutMs?: number): Promise<void>;
  makeDirectory?(host: string, path: string, recursive: boolean, timeoutMs?: number): Promise<void>;
}

interface ToolExecutorConfig {
  concurrency: number;
  maxOutputBytes: number;
  /** Optional hard ceiling for captured stdout/stderr; SSH uses a default when omitted. */
  maxCaptureBytes?: number;
  /** Characters returned to the model for one tool result; reads are capped to fit. */
  maxToolResultChars?: number;
  commandTimeoutMs: number;
  failFast: boolean;
  auditPath?: string;
}

export interface ToolContext {
  taskId: string;
  /** Model tool-call id; keeps concurrent tool events associated. */
  callId?: string;
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  targetSet: Set<string>;
  signal: AbortSignal;
  plan?: TaskPlan;
  /** SHA-256 of the approved plan, when the task has one. */
  planHash?: string;
  /** The task is this one action, so allowing it for the task would mean nothing. */
  singleAction?: boolean;
  /** Local workspace available to local-only tools. */
  workspace?: Workspace;
  /** Skills discovered for this task; `use_skill` reads only these entries. */
  skills?: readonly SkillDefinition[];
}

export type ToolStreamEvent = { callId?: string } & (
  | {
      type: 'tool-start';
      name: string;
      summary: string;
      hosts: string[];
      risk?: RiskLevel;
      detail?: string;
    }
  | { type: 'host-start'; name: string; host: string; command?: string }
  | { type: 'host-data'; host: string; stream: 'stdout' | 'stderr'; chunk: string }
  /** How far a file transfer is, at most a few times a second. */
  | { type: 'host-progress'; host: string; done: number; total: number }
  | { type: 'host-complete'; result: CommandResult }
  | { type: 'tool-result'; name: string; result: ToolResult }
  | { type: 'blocked'; name: string; reason: string; hosts: string[] }
  | { type: 'plan'; plan: TaskPlan }
);

export interface ToolHostResult {
  host: string;
  status: 'ok' | 'failed' | 'timeout' | 'skipped' | 'blocked';
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated?: boolean;
  originalBytes?: number;
  skippedReason?: string;
  error?: string;
  /** Unified diff shown for an approved write/edit. */
  diff?: string;
  /** Redacted output file id, when `read_output` can retrieve more detail. */
  outputId?: string;
  /** Run id when the command was started in the background. */
  runId?: RunId;
  /** True when the result only reports that a background run started. */
  background?: boolean;
}

export interface ToolResult {
  tool: string;
  ok: boolean;
  summary: string;
  results: ToolHostResult[];
  blocked?: string[];
  /** The approval gate refused the command, so no host ran it. */
  denied?: boolean;
  data?: unknown;
  /** Presentation metadata retained for transcript restoration, not sent to the model. */
  risk?: RiskLevel;
  detail?: string;
  hosts?: string[];
}

export interface ToolExecutorOptions {
  sessions: RemoteSessions;
  /** Shared registry that owns every exec; created from `sessions` when omitted. */
  runs?: RunSupervisor;
  classifier: RiskClassifier;
  approvals: ApprovalManager;
  audit: AuditLog;
  redactor: Redactor;
  sudo: SudoPrompt;
  config: ToolExecutorConfig;
  /** Session target inventory and resolved profiles. */
  targets: TargetRuntime;
  /** Egress policy used by network tools such as webfetch. */
  egress?: EgressOptions;
  /** Connected MCP servers exposed as dynamic tools for this workspace. */
  mcp?: McpManager;
  /**
   * Operator directory recorded in audit entries. Defaults to the process
   * working directory; the daemon passes the client's directory instead.
   */
  cwd?: string;
  onEvent?: (event: ToolStreamEvent) => void;
  onCommandResult?: (result: CommandResult) => void;
  /** Internal observer hooks; they never alter tool results. */
  hooks?: HookRegistry;
}
