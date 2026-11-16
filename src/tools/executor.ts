import type { RiskLevel } from '../config/types.js';
import type { AuditEntry, CommandResult } from '../core/types.js';
import type { Redactor } from '../safety/redaction.js';
import { truncateMiddle } from '../util/misc.js';
import { askUser, proposePlan, summarize } from './executor/agentTools.js';
import { runCommand as runCommandTool } from './executor/commands.js';
import { readFile as readFileTool, writeFile as writeFileTool } from './executor/files.js';
import { isStringArray, type ToolRuntime } from './executor/runtime.js';
import type {
  ToolContext,
  ToolExecutorOptions,
  ToolHostResult,
  ToolResult,
  ToolStreamEvent,
} from './executor/types.js';

export type {
  RemoteSessions,
  ToolContext,
  ToolExecutorConfig,
  ToolExecutorOptions,
  ToolHostResult,
  ToolResult,
  ToolStreamEvent,
} from './executor/types.js';

/**
 * Dispatches tool calls and provides the shared validation, redaction, audit,
 * and event plumbing the individual handlers use. The handlers themselves live
 * in `executor/commands.ts`, `executor/files.ts`, and `executor/agentTools.ts`.
 */
export class ToolExecutor implements ToolRuntime {
  readonly options: ToolExecutorOptions;
  private commandResultHandler?: (result: CommandResult) => void;
  private eventHandler?: (event: ToolStreamEvent) => void;

  constructor(options: ToolExecutorOptions) {
    this.options = options;
  }

  setEventHandlers(handlers: {
    onEvent?: (event: ToolStreamEvent) => void;
    onCommandResult?: (result: CommandResult) => void;
  }): void {
    this.eventHandler = handlers.onEvent;
    this.commandResultHandler = handlers.onCommandResult;
  }

  noteCommandResult(result: CommandResult): void {
    this.commandResultHandler?.(result);
    this.options.onCommandResult?.(result);
  }

  async writeAudit(entry: AuditEntry): Promise<void> {
    try {
      await this.options.audit.append(entry);
    } catch (error) {
      this.emit({
        type: 'blocked',
        name: 'audit',
        reason: `Audit log write failed: ${this.options.redactor.redact((error as Error).message)}`,
        hosts: [entry.host],
      });
    }
  }

  emit(event: ToolStreamEvent): void {
    this.eventHandler?.(event);
    this.options.onEvent?.(event);
  }

  validateHosts(input: unknown, context: ToolContext): { hosts: string[]; blocked?: string[] } {
    if (!isStringArray(input) || input.length === 0) {
      return { hosts: [], blocked: ['hosts must be a non-empty array of host names'] };
    }
    const unique = [...new Set(input.map((host) => host.trim()).filter(Boolean))];
    const outside = unique.filter((host) => !context.targetSet.has(host));
    if (outside.length > 0) return { hosts: [], blocked: outside };
    const known = new Set(this.options.hosts.map((host) => host.name));
    const unknown = unique.filter((host) => !known.has(host));
    if (unknown.length > 0) return { hosts: [], blocked: unknown };
    return { hosts: unique };
  }

  blockedResult(tool: string, blocked: string[], reason: string): ToolResult {
    this.emit({ type: 'blocked', name: tool, reason, hosts: blocked });
    return {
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
      blocked,
    };
  }

  private outputForModel(value: string): { text: string; truncated: boolean; originalBytes: number } {
    return truncateMiddle(value, this.options.config.maxOutputBytes);
  }

  toToolHostResult(result: CommandResult): ToolHostResult {
    if (result.skipped) {
      return {
        host: result.host,
        status: 'skipped',
        exitCode: null,
        durationMs: 0,
        stdout: '',
        stderr: '',
        ...(result.skipReason ? { skippedReason: result.skipReason } : {}),
      };
    }
    const stdout = this.outputForModel(this.options.redactor.redact(result.stdout));
    const stderr = this.outputForModel(this.options.redactor.redact(result.stderr));
    return {
      host: result.host,
      status: result.timedOut ? 'timeout' : result.exitCode === 0 ? 'ok' : 'failed',
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      stdout: stdout.text,
      stderr: stderr.text,
      ...(stdout.truncated || stderr.truncated
        ? {
            truncated: true,
            originalBytes: stdout.originalBytes + stderr.originalBytes,
          }
        : {}),
      ...(result.error ? { error: this.options.redactor.redact(result.error) } : {}),
    };
  }

  skippedResults(hosts: string[], reason: string): ToolHostResult[] {
    return hosts.map((host) => ({
      host,
      status: 'skipped',
      exitCode: null,
      durationMs: 0,
      stdout: '',
      stderr: '',
      skippedReason: reason,
    }));
  }

  makeSkipped(host: string, command: string, risk: RiskLevel, reason: string): CommandResult {
    const now = new Date().toISOString();
    return {
      host,
      command: this.options.redactor.redact(command),
      risk,
      exitCode: null,
      stdout: '',
      stderr: '',
      durationMs: 0,
      timedOut: false,
      remoteKilled: false,
      skipped: true,
      skipReason: reason,
      startedAt: now,
      endedAt: now,
    };
  }

  makeErrorResult(host: string, command: string, risk: RiskLevel, startedAt: string, error: string): CommandResult {
    return {
      host,
      command: this.options.redactor.redact(command),
      risk,
      exitCode: null,
      stdout: '',
      stderr: '',
      durationMs: Date.now() - new Date(startedAt).getTime(),
      timedOut: false,
      remoteKilled: false,
      skipped: false,
      error: this.options.redactor.redact(error),
      startedAt,
      endedAt: new Date().toISOString(),
    };
  }

  runCommand(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return runCommandTool(this, input, context);
  }

  readFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return readFileTool(this, input, context);
  }

  writeFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return writeFileTool(this, input, context);
  }

  askUser(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return askUser(this, input, context);
  }

  proposePlan(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return proposePlan(this, input, context);
  }

  summarize(input: Record<string, unknown>, context: ToolContext): ToolResult {
    return summarize(this, input, context);
  }
}

export function toolResultForModel(result: ToolResult, redactor: Redactor): string {
  const safe = redactor.redactObject(result);
  return JSON.stringify(safe, null, 2);
}
