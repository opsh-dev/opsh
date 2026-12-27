import type { RiskLevel } from '../config/types.js';
import type { AuditEntry, CommandResult } from '../core/types.js';
import type { PlannedCommand } from '../safety/approval.js';
import type { Redactor } from '../safety/redaction.js';
import { truncateMiddle } from '../util/text.js';
import { askUser, proposePlan, summarize, updateTodo, useSkill } from './executor/agentTools.js';
import { auditTool } from './executor/audit.js';
import { planCommand } from './executor/commands.js';
import { jobOutput, jobStop, jobWait, listJobs } from './executor/jobs.js';
import { persistOutput, readOutput as readOutputTool } from './executor/outputs.js';
import { webFetch } from './executor/webfetch.js';
import type { McpToolDescriptor } from './mcp/manager.js';
import {
  editFile as editFileTool,
  listFiles as listFilesTool,
  multiEdit as multiEditTool,
  readFile as readFileTool,
  writeFile as writeFileTool,
} from './executor/files.js';
import {
  deleteFile as deleteFileTool,
  mkdir as mkdirTool,
  moveFile as moveFileTool,
} from './executor/pathOps.js';
import { glob as globTool, grep as grepTool } from './executor/search.js';
import { runCommand as runCommandTool } from './executor/shell.js';
import {
  downloadFile as downloadFileTool,
  uploadFile as uploadFileTool,
} from './executor/transfer.js';
import { isStringArray, type ToolRuntime } from './executor/runtime.js';
import { blockedHostResult, skippedHostResult } from './executor/results.js';
import { RunSupervisor } from './runs/supervisor.js';
import type {
  ToolContext,
  ToolExecutorOptions,
  ToolHostResult,
  ToolResult,
  ToolStreamEvent,
} from './executor/types.js';

export type {
  ToolContext,
  ToolExecutorOptions,
  ToolHostResult,
  ToolResult,
  ToolStreamEvent,
} from './executor/types.js';

/**
 * Dispatches tool calls and provides the shared validation, redaction, audit,
 * and event plumbing the individual handlers use. Each handler lives in
 * `executor/`; the methods here only attach the tool-call id to its events.
 */
export class ToolExecutor implements ToolRuntime {
  readonly options: ToolExecutorOptions;
  /** Registry that owns every command's lifetime. */
  readonly runs: RunSupervisor;
  private commandResultHandler?: (result: CommandResult) => void;
  private eventHandler?: (event: ToolStreamEvent) => void;

  constructor(options: ToolExecutorOptions) {
    this.options = options;
    this.runs =
      options.runs ??
      new RunSupervisor(options.sessions, { redact: (text) => options.redactor.redact(text) });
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
      // Remote records carry the effective platform so an audit can distinguish
      // a PowerShell command from a POSIX one without re-resolving the host.
      let record = entry;
      if (record.platform === undefined && record.scope === 'remote') {
        const profile = this.options.targets.profile(record.host);
        if (profile.resolved) record = { ...record, platform: profile.platform };
      }
      await this.options.audit.append(record);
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
    if (event.type === 'tool-start') {
      this.options.hooks?.emit('tool.started', {
        tool: event.name,
        summary: event.summary,
        hosts: event.hosts,
        ...(event.risk ? { risk: event.risk } : {}),
        ...(event.detail !== undefined ? { detail: event.detail } : {}),
      });
    } else if (event.type === 'tool-result') {
      this.options.hooks?.emit('tool.finished', {
        tool: event.name,
        ok: event.result.ok,
        summary: event.result.summary,
        ...(event.result.hosts ? { hosts: event.result.hosts } : {}),
        ...(event.result.blocked && event.result.blocked.length > 0 ? { blocked: true } : {}),
      });
    } else if (event.type === 'blocked') {
      this.options.hooks?.emit('tool.blocked', {
        tool: event.name,
        reason: event.reason,
        hosts: event.hosts,
      });
    }
    this.eventHandler?.(event);
    this.options.onEvent?.(event);
  }

  /**
   * A per-call view that stamps every event with the tool-call id. Parallel
   * read tools therefore keep their transcript blocks and host output apart.
   */
  private scoped(context: ToolContext): ToolRuntime {
    if (!context.callId) return this;
    const runtime = Object.create(this) as ToolRuntime;
    Object.defineProperty(runtime, 'emit', {
      value: (event: ToolStreamEvent) => this.emit({ ...event, callId: context.callId }),
    });
    return runtime;
  }

  /** Assess a command before it runs, with the rules `runCommand` uses. */
  planCommand(command: string, hosts: string[], sudo: boolean): PlannedCommand {
    return planCommand(this, command, hosts, sudo);
  }

  validateHosts(input: unknown, context: ToolContext): { hosts: string[]; blocked?: string[] } {
    if (!isStringArray(input) || input.length === 0) {
      return { hosts: [], blocked: ['hosts must be a non-empty array of host names'] };
    }
    const unique = [...new Set(input.map((host) => host.trim()).filter(Boolean))];
    const outside = unique.filter((host) => !context.targetSet.has(host));
    if (outside.length > 0) return { hosts: [], blocked: outside };
    const known = new Set(this.options.targets.hosts.map((host) => host.name));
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
      results: blocked.map((host) => blockedHostResult(host, reason)),
      blocked,
    };
  }

  private outputForModel(value: string): { text: string; truncated: boolean; originalBytes: number } {
    return truncateMiddle(value, this.options.config.maxOutputBytes);
  }

  async toToolHostResult(result: CommandResult, context?: ToolContext): Promise<ToolHostResult> {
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
    const captureTruncated = result.stdoutTruncated === true || result.stderrTruncated === true;
    const outputId = await persistOutput(this, {
      taskId: context?.taskId ?? 'unknown',
      host: result.host,
      command: result.command,
      stdout: this.options.redactor.redact(result.stdout),
      stderr: this.options.redactor.redact(result.stderr),
      truncated: captureTruncated || stdout.truncated || stderr.truncated,
    });
    return {
      host: result.host,
      status: result.timedOut ? 'timeout' : result.exitCode === 0 ? 'ok' : 'failed',
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      stdout: stdout.text,
      stderr: stderr.text,
      ...(outputId ? { outputId } : {}),
      ...(result.background && result.runId ? { runId: result.runId, background: true } : {}),
      ...(stdout.truncated || stderr.truncated || captureTruncated
        ? {
            truncated: true,
            originalBytes: captureTruncated
              ? (result.stdoutBytes ?? stdout.originalBytes) + (result.stderrBytes ?? stderr.originalBytes)
              : stdout.originalBytes + stderr.originalBytes,
          }
        : {}),
      ...(result.error ? { error: this.options.redactor.redact(result.error) } : {}),
    };
  }

  skippedResults(hosts: string[], reason: string): ToolHostResult[] {
    return hosts.map((host) => skippedHostResult(host, reason));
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
    return runCommandTool(this.scoped(context), input, context);
  }

  readFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return readFileTool(this.scoped(context), input, context);
  }

  writeFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return writeFileTool(this.scoped(context), input, context);
  }

  editFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return editFileTool(this.scoped(context), input, context);
  }

  multiEdit(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return multiEditTool(this.scoped(context), input, context);
  }

  listFiles(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return listFilesTool(this.scoped(context), input, context);
  }

  glob(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return globTool(this.scoped(context), input, context);
  }

  grep(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return grepTool(this.scoped(context), input, context);
  }

  deleteFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return deleteFileTool(this.scoped(context), input, context);
  }

  moveFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return moveFileTool(this.scoped(context), input, context);
  }

  mkdir(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return mkdirTool(this.scoped(context), input, context);
  }

  uploadFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return uploadFileTool(this.scoped(context), input, context);
  }

  downloadFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return downloadFileTool(this.scoped(context), input, context);
  }

  askUser(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return askUser(this.scoped(context), input, context);
  }

  proposePlan(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return proposePlan(this.scoped(context), input, context);
  }

  summarize(input: Record<string, unknown>, context: ToolContext): ToolResult {
    return summarize(this.scoped(context), input, context);
  }

  updateTodo(input: Record<string, unknown>, context: ToolContext): ToolResult {
    return updateTodo(this.scoped(context), input, context);
  }

  useSkill(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return useSkill(this.scoped(context), input, context);
  }

  readOutput(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return readOutputTool(this.scoped(context), input, context);
  }

  listJobs(input: Record<string, unknown>, context: ToolContext): ToolResult {
    return listJobs(this.scoped(context), input, context);
  }

  jobOutput(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return jobOutput(this.scoped(context), input, context);
  }

  jobStop(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return jobStop(this.scoped(context), input, context);
  }

  jobWait(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return jobWait(this.scoped(context), input, context);
  }

  webFetch(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    return webFetch(this.scoped(context), input, context);
  }

  /** Run one discovered MCP tool after approval, with audit, redaction, and caps. */
  async mcpTool(
    descriptor: McpToolDescriptor,
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult> {
    const runtime = this.scoped(context);
    const host = `mcp:${descriptor.server}`;
    if (!this.options.mcp) {
      return runtime.blockedResult(
        descriptor.modelName,
        [host],
        'MCP is not available in this workspace.',
      );
    }
    const risk: RiskLevel = descriptor.readOnly ? 'read-only' : 'modifying';
    const capabilities = descriptor.readOnly ? (['read'] as const) : (['exec'] as const);
    let argsSummary: string;
    try {
      argsSummary = this.options.redactor.redact(JSON.stringify(input));
    } catch {
      argsSummary = '(unserializable arguments)';
    }
    if (argsSummary.length > 2_000) argsSummary = `${argsSummary.slice(0, 2_000)}…`;
    const command = `mcp ${descriptor.server}/${descriptor.tool} ${argsSummary}`;
    const approval = await this.options.approvals.approveMcpCall(
      {
        server: descriptor.server,
        tool: descriptor.tool,
        args: input,
        readOnly: descriptor.readOnly,
        ...(descriptor.description ? { description: descriptor.description } : {}),
      },
      context.signal,
    );
    const started = Date.now();
    if (!approval.approved) {
      await auditTool(runtime, context, {
        host,
        command,
        risk,
        approvalSource: approval.source,
        exitCode: null,
        durationMs: 0,
        action: 'mcp',
        scope: 'local',
        decision: 'deny',
        rule: 'mcp.call',
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        capabilities: approval.capabilities ?? [...capabilities],
      });
      return runtime.blockedResult(
        descriptor.modelName,
        [host],
        approval.reason ?? 'MCP tool call denied',
      );
    }
    try {
      const outcome = await this.options.mcp.callTool(descriptor.server, descriptor.tool, input, {
        signal: context.signal,
        maxBytes: Math.max(
          this.options.config.maxOutputBytes,
          this.options.config.maxCaptureBytes ?? this.options.config.maxOutputBytes,
        ),
      });
      const redacted = this.options.redactor.redact(outcome.text);
      const outputId = await persistOutput(runtime, {
        taskId: context.taskId,
        host,
        command: `mcp ${descriptor.server}/${descriptor.tool}`,
        stdout: redacted,
        stderr: '',
        truncated: outcome.truncated,
      });
      const display = this.outputForModel(redacted);
      const durationMs = outcome.durationMs;
      const result: ToolResult = {
        tool: descriptor.modelName,
        ok: outcome.ok,
        summary: outcome.ok
          ? `MCP ${descriptor.server}/${descriptor.tool} completed (${durationMs}ms)`
          : `MCP ${descriptor.server}/${descriptor.tool} returned an error`,
        results: [
          {
            host,
            status: outcome.ok ? 'ok' : 'failed',
            exitCode: outcome.ok ? 0 : 1,
            durationMs,
            stdout: display.text,
            stderr: '',
            ...(outcome.truncated || display.truncated
              ? { truncated: true, originalBytes: outcome.originalBytes }
              : {}),
            ...(outputId ? { outputId } : {}),
          },
        ],
        risk,
        detail: `${descriptor.server}/${descriptor.tool}`,
        hosts: [host],
      };
      await auditTool(runtime, context, {
        host,
        command,
        risk,
        approvalSource: approval.source,
        exitCode: outcome.ok ? 0 : 1,
        durationMs,
        action: 'mcp',
        scope: 'local',
        decision: 'allow',
        rule: 'mcp.call',
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        capabilities: approval.capabilities ?? [...capabilities],
      });
      return result;
    } catch (error) {
      const message = this.options.redactor.redact(
        error instanceof Error ? error.message : String(error),
      );
      const durationMs = Date.now() - started;
      await auditTool(runtime, context, {
        host,
        command,
        risk,
        approvalSource: approval.source,
        exitCode: null,
        durationMs,
        action: 'mcp',
        scope: 'local',
        decision: 'allow',
        rule: 'mcp.call',
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        capabilities: approval.capabilities ?? [...capabilities],
      });
      return {
        tool: descriptor.modelName,
        ok: false,
        summary: `MCP ${descriptor.server}/${descriptor.tool} failed: ${message}`,
        results: [
          {
            host,
            status: 'failed',
            exitCode: null,
            durationMs,
            stdout: '',
            stderr: '',
            error: message,
          },
        ],
        risk,
        detail: `${descriptor.server}/${descriptor.tool}`,
        hosts: [host],
      };
    }
  }
}

/** Aggregate characters of one tool result sent back to the model. */
export const DEFAULT_MAX_TOOL_RESULT_CHARS = 12_000;

/** Clip the middle of output so the start and the end (often the error) both survive. */
function clipText(
  text: string,
  maxChars: number,
  noteFor: (omitted: number) => string = (omitted) => `\n[... ${omitted} characters omitted]\n`,
): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  const note = noteFor(chars.length - maxChars);
  const budget = Math.max(0, maxChars - note.length);
  if (budget === 0) return note.trim();
  const head = Math.floor(budget * 0.7);
  const tail = budget - head;
  return `${chars.slice(0, head).join('')}${note}${tail > 0 ? chars.slice(-tail).join('') : ''}`;
}

/** A proposed or edited plan is model-visible context, unlike the rest of `data`. */
function planText(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const plan = (data as { plan?: unknown }).plan;
  if (!plan || typeof plan !== 'object') return undefined;
  const { text, status } = plan as { text?: unknown; status?: unknown };
  if (typeof text !== 'string' || text.length === 0) return undefined;
  return `plan${typeof status === 'string' ? ` (${status})` : ''}:\n${text}`;
}

function hostHeader(host: ToolHostResult): string {
  const parts = [`host: ${host.host}`, host.status];
  if (host.exitCode !== null) parts.push(`exit=${host.exitCode}`);
  if (host.durationMs > 0) parts.push(`${host.durationMs}ms`);
  if (host.truncated) parts.push(`truncated=${host.originalBytes ?? '?'}B`);
  if (host.outputId) parts.push(`output_id=${host.outputId}`);
  if (host.background && host.runId) parts.push(`run_id=${host.runId}`);
  return parts.join(' | ');
}

/**
 * Serialize a tool result for the model in a compact, line-oriented form.
 * JSON with indentation costs tokens on every retry; this keeps the facts and
 * drops internal metadata (`data`, duplicated summaries). `maxChars` is an
 * aggregate cap across every host in the result, not a per-host cap.
 */
export function toolResultForModel(
  result: ToolResult,
  redactor: Redactor,
  maxChars = DEFAULT_MAX_TOOL_RESULT_CHARS,
): string {
  const safe = redactor.redactObject(result);
  const limit = Math.max(1_024, Math.floor(maxChars));
  const head = [`tool: ${safe.tool} (${safe.ok ? 'ok' : 'failed'})`, `summary: ${safe.summary}`];
  if (safe.blocked && safe.blocked.length > 0) head.push(`blocked: ${safe.blocked.join(', ')}`);
  const plan = planText(safe.data);
  if (plan) head.push(clipText(plan, limit));

  const hosts = safe.results ?? [];
  const headers = hosts.map((host) => {
    const lines = [hostHeader(host)];
    if (host.skippedReason) lines.push(`skipped: ${host.skippedReason}`);
    if (host.error) lines.push(`error: ${host.error}`);
    return lines.join('\n');
  });

  const outputCount = hosts.reduce(
    (count, host) => count + (host.stdout ? 1 : 0) + (host.stderr ? 1 : 0),
    0,
  );
  const fixed = head.join('\n') + (headers.length > 0 ? `\n${headers.join('\n')}` : '');
  const available = Math.max(0, limit - fixed.length);
  // Leave room for each stream's truncation note so the bodies fit the budget.
  const share = outputCount > 0 ? Math.max(1, Math.floor(available / outputCount) - 80) : 0;

  const sections = hosts.map((host, index) => {
    const lines = [headers[index]!];
    const noteFor = (omitted: number): string => {
      if (host.outputId) {
        return `\n[... ${omitted} characters omitted; use read_output with output_id=${host.outputId}]\n`;
      }
      if (host.truncated) {
        return `\n[... ${omitted} characters omitted; full output was not retained]\n`;
      }
      return `\n[... ${omitted} characters omitted; full output is in the task history]\n`;
    };
    if (host.stdout) lines.push(`stdout:\n${clipText(host.stdout, share, noteFor)}`);
    if (host.stderr) lines.push(`stderr:\n${clipText(host.stderr, share, noteFor)}`);
    return lines.join('\n');
  });

  const text = [head.join('\n'), ...sections].join('\n');
  return clipText(text, limit);
}
