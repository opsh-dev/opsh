import type { HostConfig, RiskLevel } from '../config/types.js';
import type {
  ApprovalSource,
  AuditEntry,
  CommandResult,
  ConnectionStatus,
  ExecOptions,
  ExecResult,
  TaskPlan,
} from '../core/types.js';
import type { RiskClassifier } from '../safety/risk.js';
import type { ApprovalManager } from '../safety/approval.js';
import type { AuditLog } from '../safety/audit.js';
import type { Redactor } from '../safety/redaction.js';
import type { SudoPrompt } from '../core/types.js';
import { mapLimit, truncateMiddle } from '../util/misc.js';
import { createTwoFilesPatch } from 'diff';

export interface RemoteSessions {
  status(host: string): ConnectionStatus;
  exec(host: string, command: string, options: ExecOptions): Promise<ExecResult>;
  readFile(host: string, path: string, maxBytes: number, timeoutMs?: number): Promise<{ content: string; truncated: boolean; size: number }>;
  writeFile(host: string, path: string, content: string, mode?: number, timeoutMs?: number): Promise<void>;
}

export interface ToolExecutorConfig {
  concurrency: number;
  maxOutputBytes: number;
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

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function splitCommandRisk(risk: RiskLevel): RiskLevel {
  return risk === 'read-only' ? 'read-only' : risk;
}

export class ToolExecutor {
  private commandResultHandler?: (result: CommandResult) => void;
  private eventHandler?: (event: ToolStreamEvent) => void;

  constructor(private readonly options: ToolExecutorOptions) {}

  setEventHandlers(handlers: {
    onEvent?: (event: ToolStreamEvent) => void;
    onCommandResult?: (result: CommandResult) => void;
  }): void {
    this.eventHandler = handlers.onEvent;
    this.commandResultHandler = handlers.onCommandResult;
  }

  private noteCommandResult(result: CommandResult): void {
    this.commandResultHandler?.(result);
    this.options.onCommandResult?.(result);
  }

  private async writeAudit(entry: AuditEntry): Promise<void> {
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

  private emit(event: ToolStreamEvent): void {
    this.eventHandler?.(event);
    this.options.onEvent?.(event);
  }

  private validateHosts(input: unknown, context: ToolContext): { hosts: string[]; blocked?: string[] } {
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

  private blockedResult(tool: string, blocked: string[], reason: string): ToolResult {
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

  private toToolHostResult(result: CommandResult): ToolHostResult {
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

  async runCommand(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const validation = this.validateHosts(input.hosts, context);
    if (validation.blocked) {
      const reason =
        validation.hosts.length === 0 && validation.blocked[0]?.startsWith('hosts must')
          ? validation.blocked[0]!
          : `BLOCKED: attempted to run outside the current target set: ${validation.blocked.join(', ')}`;
      return this.blockedResult('run_command', validation.blocked, reason);
    }
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) return this.blockedResult('run_command', validation.hosts, 'command must be a non-empty string');
    const sudo = input.sudo === true;
    const requestedTimeout = typeof input.timeout === 'number' && input.timeout > 0 ? input.timeout * 1000 : this.options.config.commandTimeoutMs;
    const timeoutMs = Math.max(1000, Math.min(requestedTimeout, Math.max(this.options.config.commandTimeoutMs, 1000) * 5));
    const baseRisk = this.options.classifier.classify(command);
    const risk: RiskLevel = sudo ? (baseRisk.level === 'read-only' ? 'modifying' : baseRisk.level) : baseRisk.level;

    const connected: string[] = [];
    const skipped: string[] = [];
    for (const host of validation.hosts) {
      const status = this.options.sessions.status(host);
      if (status === 'connected') connected.push(host);
      else skipped.push(host);
    }
    this.emit({
      type: 'tool-start',
      name: 'run_command',
      summary: `${risk}: ${this.options.redactor.redact(command)}`,
      hosts: validation.hosts,
    });
    if (connected.length === 0) {
      const skippedResults = this.skippedResults(validation.hosts, 'Host is not connected');
      for (const skippedResult of skippedResults) {
        this.emit({
          type: 'host-complete',
          result: this.makeSkipped(skippedResult.host, command, risk, 'Host is not connected'),
        });
      }
      return {
        tool: 'run_command',
        ok: false,
        summary: `No connected hosts. Skipped: ${validation.hosts.join(', ')}`,
        results: skippedResults,
      };
    }

    const approval = await this.options.approvals.approveCommand(context.taskId, command, risk, connected, context.signal);
    if (!approval.approved) {
      this.emit({
        type: 'blocked',
        name: 'run_command',
        reason: approval.reason ?? 'Approval denied',
        hosts: validation.hosts,
      });
      return {
        tool: 'run_command',
        ok: false,
        summary: `Command was not executed: ${approval.reason ?? 'not approved'}`,
        results: this.skippedResults(validation.hosts, approval.reason ?? 'Approval denied'),
        data: { risk, approvalSource: approval.source, classification: baseRisk },
      };
    }

    if (sudo) {
      // Prompt before starting any host so a cancelled prompt never leaves a partial run.
      for (const host of connected) await this.options.sudo.getPassword(host, context.signal);
    }

    const failFast = this.options.config.failFast;
    const abort = new AbortController();
    const combinedSignal = AbortSignal.any ? AbortSignal.any([context.signal, abort.signal]) : context.signal;
    const results: CommandResult[] = [];
    let abortedForFailFast = false;

    const executed = await mapLimit(connected, this.options.config.concurrency, async (host) => {
      if (combinedSignal.aborted) {
        const skippedResult = this.makeSkipped(host, command, risk, 'Cancelled before execution');
        this.emit({ type: 'host-complete', result: skippedResult });
        return skippedResult;
      }
      const startedAt = new Date().toISOString();
      this.emit({ type: 'host-start', name: 'run_command', host, command: this.options.redactor.redact(command) });
      let sudoPassword: string | undefined;
      try {
        if (sudo) sudoPassword = await this.options.sudo.getPassword(host, combinedSignal);
      } catch (error) {
        const result = this.makeErrorResult(host, command, risk, startedAt, (error as Error).message);
        this.emit({ type: 'host-complete', result });
        if (failFast) abort.abort();
        return result;
      }
      try {
        const execResult = await this.options.sessions.exec(host, command, {
          timeoutMs,
          ...(sudoPassword ? { sudoPassword } : {}),
          signal: combinedSignal,
          onStdout: (chunk) => this.emit({ type: 'host-data', host, stream: 'stdout', chunk: this.options.redactor.redact(chunk) }),
          onStderr: (chunk) => this.emit({ type: 'host-data', host, stream: 'stderr', chunk: this.options.redactor.redact(chunk) }),
        });
        const result: CommandResult = {
          host,
          command: this.options.redactor.redact(command),
          risk,
          exitCode: execResult.exitCode,
          ...(execResult.signal ? { signal: execResult.signal } : {}),
          stdout: this.options.redactor.redact(execResult.stdout),
          stderr: this.options.redactor.redact(execResult.stderr),
          durationMs: execResult.durationMs,
          timedOut: execResult.timedOut,
          remoteKilled: execResult.remoteKilled,
          skipped: false,
          startedAt,
          endedAt: new Date().toISOString(),
        };
        this.emit({ type: 'host-complete', result });
        this.noteCommandResult(result);
        await this.writeAudit({
          ts: result.endedAt,
          taskId: context.taskId,
          host,
          command: this.options.redactor.redact(command),
          risk,
          approvalSource: approval.source,
          exitCode: execResult.exitCode,
          durationMs: execResult.durationMs,
          timedOut: execResult.timedOut,
          userPrompt: this.options.redactor.redact(context.prompt),
          cwd: process.cwd(),
        });
        if (failFast && (execResult.exitCode !== 0 || execResult.timedOut)) {
          abortedForFailFast = true;
          abort.abort();
        }
        return result;
      } catch (error) {
        const result = this.makeErrorResult(host, command, risk, startedAt, this.options.redactor.redact((error as Error).message));
        this.emit({ type: 'host-complete', result });
        this.noteCommandResult(result);
        await this.writeAudit({
          ts: result.endedAt,
          taskId: context.taskId,
          host,
          command: this.options.redactor.redact(command),
          risk,
          approvalSource: approval.source,
          exitCode: null,
          durationMs: result.durationMs,
          timedOut: false,
          userPrompt: this.options.redactor.redact(context.prompt),
          cwd: process.cwd(),
        });
        if (failFast) {
          abortedForFailFast = true;
          abort.abort();
        }
        return result;
      }
    });
    results.push(...executed);
    for (const host of skipped) {
      const result = this.makeSkipped(host, command, risk, 'Host is not connected');
      results.push(result);
      this.emit({ type: 'host-complete', result });
    }

    const ordered = validation.hosts.map((host) => results.find((result) => result.host === host)!).filter(Boolean);
    const anyFailed = ordered.some((result) => !result.skipped && (result.exitCode !== 0 || result.timedOut || result.error));
    const toolResults = ordered.map((result) => this.toToolHostResult(result));
    const summary = `${ordered.length} host(s): ${toolResults.filter((item) => item.status === 'ok').length} ok, ${
      toolResults.filter((item) => item.status === 'failed' || item.status === 'timeout').length
    } failed, ${toolResults.filter((item) => item.status === 'skipped').length} skipped${
      abortedForFailFast ? ' (fail-fast aborted remaining hosts)' : ''
    }`;
    const result: ToolResult = {
      tool: 'run_command',
      ok: !anyFailed,
      summary,
      results: toolResults,
      data: {
        risk,
        classification: baseRisk,
        approvalSource: approval.source,
        timeoutMs,
        failFastAborted: abortedForFailFast,
      },
    };
    this.emit({ type: 'tool-result', name: 'run_command', result });
    return result;
  }

  private skippedResults(hosts: string[], reason: string): ToolHostResult[] {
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

  private makeSkipped(host: string, command: string, risk: RiskLevel, reason: string): CommandResult {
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

  private makeErrorResult(host: string, command: string, risk: RiskLevel, startedAt: string, error: string): CommandResult {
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

  async readFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const validation = this.validateHosts(input.hosts, context);
    if (validation.blocked) {
      return this.blockedResult(
        'read_file',
        validation.blocked,
        validation.blocked[0]?.startsWith('hosts must')
          ? validation.blocked[0]!
          : `BLOCKED: attempted to read outside the current target set: ${validation.blocked.join(', ')}`,
      );
    }
    const path = typeof input.path === 'string' ? input.path.trim() : '';
    if (!path) return this.blockedResult('read_file', validation.hosts, 'path must be a non-empty string');
    const maxBytes =
      typeof input.max_bytes === 'number' && input.max_bytes > 0
        ? Math.min(input.max_bytes, this.options.config.maxOutputBytes)
        : this.options.config.maxOutputBytes;
    this.emit({ type: 'tool-start', name: 'read_file', summary: `read ${this.options.redactor.redact(path)}`, hosts: validation.hosts });

    const results = await mapLimit(validation.hosts, this.options.config.concurrency, async (host): Promise<ToolHostResult> => {
      if (this.options.sessions.status(host) !== 'connected') {
        return {
          host,
          status: 'skipped',
          exitCode: null,
          durationMs: 0,
          stdout: '',
          stderr: '',
          skippedReason: 'Host is not connected',
        };
      }
      this.emit({ type: 'host-start', name: 'read_file', host });
      const started = Date.now();
      try {
        const file = await this.options.sessions.readFile(host, path, maxBytes, this.options.config.commandTimeoutMs);
        const content = this.options.redactor.redact(file.content);
        const result: ToolHostResult = {
          host,
          status: 'ok',
          exitCode: 0,
          durationMs: Date.now() - started,
          stdout: content,
          stderr: '',
          ...(file.truncated ? { truncated: true, originalBytes: file.size } : {}),
        };
        this.emit({ type: 'host-data', host, stream: 'stdout', chunk: content });
        return result;
      } catch (error) {
        return {
          host,
          status: 'failed',
          exitCode: null,
          durationMs: Date.now() - started,
          stdout: '',
          stderr: '',
          error: this.options.redactor.redact((error as Error).message),
        };
      }
    });
    const result: ToolResult = {
      tool: 'read_file',
      ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
      summary: `Read ${this.options.redactor.redact(path)} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
      results,
    };
    this.emit({ type: 'tool-result', name: 'read_file', result });
    return result;
  }

  async writeFile(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const validation = this.validateHosts(input.hosts, context);
    if (validation.blocked) {
      return this.blockedResult(
        'write_file',
        validation.blocked,
        validation.blocked[0]?.startsWith('hosts must')
          ? validation.blocked[0]!
          : `BLOCKED: attempted to write outside the current target set: ${validation.blocked.join(', ')}`,
      );
    }
    const path = typeof input.path === 'string' ? input.path.trim() : '';
    const content = typeof input.content === 'string' ? input.content : undefined;
    if (!path) return this.blockedResult('write_file', validation.hosts, 'path must be a non-empty string');
    if (content === undefined) return this.blockedResult('write_file', validation.hosts, 'content must be a string');
    if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
      return this.blockedResult('write_file', validation.hosts, 'content exceeds the 1 MiB write limit');
    }
    const mode = typeof input.mode === 'number' ? input.mode : 0o644;
    if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
      return this.blockedResult('write_file', validation.hosts, 'mode must be an integer between 0 and 0777');
    }
    this.emit({ type: 'tool-start', name: 'write_file', summary: `write ${this.options.redactor.redact(path)}`, hosts: validation.hosts });

    const results = await mapLimit(validation.hosts, this.options.config.concurrency, async (host): Promise<ToolHostResult> => {
      if (this.options.sessions.status(host) !== 'connected') {
        return {
          host,
          status: 'skipped',
          exitCode: null,
          durationMs: 0,
          stdout: '',
          stderr: '',
          skippedReason: 'Host is not connected',
        };
      }
      const started = Date.now();
      this.emit({ type: 'host-start', name: 'write_file', host, command: `write ${this.options.redactor.redact(path)}` });
      let old = '';
      try {
        const existing = await this.options.sessions.readFile(host, path, 1024 * 1024);
        old = existing.content;
      } catch {
        old = '';
      }
      const diff = createTwoFilesPatch(
        `/remote/${host}${path} (current)`,
        `/remote/${host}${path} (new)`,
        old,
        content,
        old ? '' : 'new file',
        '',
        { context: 3 },
      );
      const approval = await this.options.approvals.approveWrite(context.taskId, host, path, diff, context.signal);
      if (!approval.approved) {
        this.emit({ type: 'blocked', name: 'write_file', reason: approval.reason ?? 'Write denied', hosts: [host] });
        return {
          host,
          status: 'blocked',
          exitCode: null,
          durationMs: Date.now() - started,
          stdout: '',
          stderr: '',
          skippedReason: approval.reason ?? 'Write denied',
        };
      }
      try {
        await this.options.sessions.writeFile(host, path, content, mode, this.options.config.commandTimeoutMs);
        await this.writeAudit({
          ts: new Date().toISOString(),
          taskId: context.taskId,
          host,
          command: this.options.redactor.redact(`write_file ${path} (${Buffer.byteLength(content, 'utf8')} bytes, mode ${mode.toString(8)})`),
          risk: 'modifying',
          approvalSource: approval.source,
          exitCode: 0,
          durationMs: Date.now() - started,
          timedOut: false,
          userPrompt: this.options.redactor.redact(context.prompt),
          cwd: process.cwd(),
        });
        return {
          host,
          status: 'ok',
          exitCode: 0,
          durationMs: Date.now() - started,
          stdout: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${path}`,
          stderr: '',
        };
      } catch (error) {
        return {
          host,
          status: 'failed',
          exitCode: null,
          durationMs: Date.now() - started,
          stdout: '',
          stderr: '',
          error: this.options.redactor.redact((error as Error).message),
        };
      }
    });
    const result: ToolResult = {
      tool: 'write_file',
      ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
      summary: `Wrote ${this.options.redactor.redact(path)} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
      results,
    };
    this.emit({ type: 'tool-result', name: 'write_file', result });
    return result;
  }

  async askUser(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const question = typeof input.question === 'string' ? input.question.trim() : '';
    if (!question) return this.blockedResult('ask_user', context.targetHosts, 'question must be a non-empty string');
    const options = isStringArray(input.options) ? input.options : undefined;
    const answer = await this.options.approvals.askUser(question, context.targetHosts, options, context.signal);
    return {
      tool: 'ask_user',
      ok: true,
      summary: answer.answer ? `User answered: ${answer.answer}` : 'User did not answer',
      results: [],
      data: { answer: answer.answer ?? '' },
    };
  }

  async proposePlan(input: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    const text = typeof input.plan === 'string' ? this.options.redactor.redact(input.plan.trim()) : '';
    if (!text) return this.blockedResult('propose_plan', context.targetHosts, 'plan must be a non-empty string');
    const decision = await this.options.approvals.approvePlan(context.taskId, text, context.signal);
    if (!decision.approved) {
      const plan: TaskPlan = { text, status: 'rejected' };
      this.emit({ type: 'plan', plan });
      return {
        tool: 'propose_plan',
        ok: false,
        summary: 'The user rejected the plan. Stop and ask for new direction.',
        results: [],
        data: { plan, rejected: true },
      };
    }
    const edited = decision.editedText?.trim();
    const safeEdited = edited ? this.options.redactor.redact(edited) : undefined;
    const plan: TaskPlan = { text: safeEdited || text, status: safeEdited ? 'edited' : 'approved' };
    this.emit({ type: 'plan', plan });
    return {
      tool: 'propose_plan',
      ok: true,
      summary: `Plan ${safeEdited ? 'edited and ' : ''}approved by the user. Execute it step by step.`,
      results: [],
      data: { plan },
    };
  }

  summarize(input: Record<string, unknown>, context: ToolContext): ToolResult {
    const findings = typeof input.findings === 'string' ? input.findings.trim() : '';
    if (!findings) return this.blockedResult('summarize', context.targetHosts, 'findings must be a non-empty string');
    return {
      tool: 'summarize',
      ok: true,
      summary: this.options.redactor.redact(findings),
      results: [],
      data: { final: true },
    };
  }
}

export function toolResultForModel(result: ToolResult, redactor: Redactor): string {
  const safe = redactor.redactObject(result);
  return JSON.stringify(safe, null, 2);
}
