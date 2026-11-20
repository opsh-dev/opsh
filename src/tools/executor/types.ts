import type { HostConfig } from '../../config/types.js';
import type { CommandResult, ConnectionStatus, ExecOptions, ExecResult, SudoPrompt, TaskPlan } from '../../core/types.js';
import type { ApprovalManager } from '../../safety/approval.js';
import type { AuditLog } from '../../safety/audit.js';
import type { Redactor } from '../../safety/redaction.js';
import type { RiskClassifier } from '../../safety/risk.js';

interface RemoteSessions {
  status(host: string): ConnectionStatus;
  exec(host: string, command: string, options: ExecOptions): Promise<ExecResult>;
  readFile(host: string, path: string, maxBytes: number, timeoutMs?: number): Promise<{ content: string; truncated: boolean; size: number }>;
  writeFile(host: string, path: string, content: string, mode?: number, timeoutMs?: number): Promise<void>;
}

interface ToolExecutorConfig {
  concurrency: number;
  maxOutputBytes: number;
  /** Optional hard ceiling for captured stdout/stderr; SSH uses a default when omitted. */
  maxCaptureBytes?: number;
  commandTimeoutMs: number;
  failFast: boolean;
  auditPath?: string;
}

export interface ToolContext {
  taskId: string;
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  targetSet: Set<string>;
  signal: AbortSignal;
  plan?: TaskPlan;
}

export type ToolStreamEvent =
  | { type: 'tool-start'; name: string; summary: string; hosts: string[] }
  | { type: 'host-start'; name: string; host: string; command?: string }
  | { type: 'host-data'; host: string; stream: 'stdout' | 'stderr'; chunk: string }
  | { type: 'host-complete'; result: CommandResult }
  | { type: 'tool-result'; name: string; result: ToolResult }
  | { type: 'blocked'; name: string; reason: string; hosts: string[] }
  | { type: 'plan'; plan: TaskPlan };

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
}

export interface ToolResult {
  tool: string;
  ok: boolean;
  summary: string;
  results: ToolHostResult[];
  blocked?: string[];
  data?: unknown;
}

export interface ToolExecutorOptions {
  sessions: RemoteSessions;
  classifier: RiskClassifier;
  approvals: ApprovalManager;
  audit: AuditLog;
  redactor: Redactor;
  sudo: SudoPrompt;
  config: ToolExecutorConfig;
  hosts: HostConfig[];
  onEvent?: (event: ToolStreamEvent) => void;
  onCommandResult?: (result: CommandResult) => void;
}
