import type { RiskLevel } from '../../config/types.js';
import type { AuditEntry, CommandResult } from '../../core/types.js';
import type { RunSupervisor } from '../runs/supervisor.js';
import type {
  ToolContext,
  ToolExecutorOptions,
  ToolHostResult,
  ToolResult,
  ToolStreamEvent,
} from './types.js';

/** Shared helpers exposed by `ToolExecutor` to the individual tool handlers. */
export interface ToolRuntime {
  readonly options: ToolExecutorOptions;
  /** The registry that owns every command's lifetime. */
  readonly runs: RunSupervisor;
  emit(event: ToolStreamEvent): void;
  noteCommandResult(result: CommandResult): void;
  writeAudit(entry: AuditEntry): Promise<void>;
  validateHosts(input: unknown, context: ToolContext): { hosts: string[]; blocked?: string[] };
  blockedResult(tool: string, blocked: string[], reason: string): ToolResult;
  toToolHostResult(result: CommandResult, context?: ToolContext): Promise<ToolHostResult>;
  skippedResults(hosts: string[], reason: string): ToolHostResult[];
  makeSkipped(host: string, command: string, risk: RiskLevel, reason: string): CommandResult;
  makeErrorResult(host: string, command: string, risk: RiskLevel, startedAt: string, error: string): CommandResult;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
