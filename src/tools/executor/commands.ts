import type { RiskLevel } from '../../config/types.js';
import type { AuditAction, Capability, CommandResult, ExecResult, SudoAccess } from '../../core/types.js';
import { mixedFamilyError, profileLabel } from '../../core/profile.js';
import type { PlannedCommand } from '../../safety/approval.js';
import { commandCapabilities } from '../../safety/capabilities.js';
import { findSensitiveReadPath } from '../../safety/paths.js';
import { maxAssessment, type RiskAssessment } from '../../safety/risk.js';
import { isSudoPasswordError } from '../../safety/sudo.js';
import { mapLimit } from '../../util/mapLimit.js';
import { auditTool, type ToolAuditOptions } from './audit.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult, ToolHostResult } from './types.js';

/** Why the operator is asked to approve a command. */
function approvalReason(
  assessment: RiskAssessment,
  sensitivePath: string | undefined,
): string {
  if (sensitivePath) return `Reads a sensitive file: ${sensitivePath}`;
  return (assessment.known ? undefined : assessment.reason) ?? assessment.description;
}

/** Learn how to run sudo on every host: check them together, then ask for passwords one at a time. */
export async function prepareSudo(runtime: ToolRuntime, hosts: readonly string[], signal: AbortSignal): Promise<void> {
  const { sudo, config } = runtime.options;
  await mapLimit(hosts, config.concurrency, (host) => sudo.probe(host, signal));
  for (const host of hosts) await sudo.access(host, signal);
}

/** Classify one command for the hosts it would run on. Execution and plans share this. */
export function assessCommand(
  runtime: ToolRuntime,
  command: string,
  hosts: readonly string[],
  sudo: boolean,
): { assessment: RiskAssessment; sensitivePath: string | undefined; capabilities: Capability[] } {
  const { classifier, targets } = runtime.options;
  const profiles = hosts.map((host) => targets.profile(host));
  const assessment = maxAssessment(profiles.map((profile) => classifier.classify(command, profile)));
  const sensitivePath =
    profiles.length > 0
      ? profiles
          .map((profile) => findSensitiveReadPath(command, profile.platform))
          .find((value): value is string => value !== undefined)
      : findSensitiveReadPath(command);
  return {
    assessment,
    sensitivePath,
    capabilities: commandCapabilities({
      sudo,
      egress: assessment.ruleId === 'egress',
      sensitiveRead: sensitivePath !== undefined,
    }),
  };
}

/** Assess a command listed ahead of time, in a plan or a runbook. */
export function planCommand(
  runtime: ToolRuntime,
  command: string,
  hosts: string[],
  sudo: boolean,
): PlannedCommand {
  const { assessment, capabilities } = assessCommand(runtime, command, hosts, sudo);
  return {
    command,
    hosts,
    sudo,
    risk: assessment.level,
    known: assessment.known,
    description: assessment.description,
    capabilities,
  };
}

export async function runCommand(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
  meta?: {
    name?: string;
    action?: AuditAction;
    capabilities?: Capability[];
    risk?: RiskLevel;
    reason?: string;
    /** File path recorded in the audit log. */
    path?: string;
    /** Replace the SSH command with a transport-level operation (SFTP file tools). */
    execute?: (host: string) => Promise<ExecResult>;
  },
): Promise<ToolResult> {
  const { options } = runtime;
  const toolName = meta?.name ?? 'run_command';
  const auditAction = meta?.action ?? 'exec';
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    const malformed = validation.blocked[0]?.startsWith('hosts must') === true;
    if (!malformed) {
      const attempted = typeof input.command === 'string' ? input.command.trim() : '';
      const attemptedRisk = attempted ? options.classifier.classify(attempted).level : 'modifying';
      for (const host of validation.blocked) {
        await auditTool(runtime, context, {
          host,
          command: attempted,
          risk: attemptedRisk,
          approvalSource: 'policy',
          action: auditAction,
          decision: 'deny',
          rule: 'target.containment',
          scope: 'remote',
          capabilities: meta?.capabilities ?? commandCapabilities(),
        });
      }
    }
    const reason =
      validation.hosts.length === 0 && malformed
        ? validation.blocked[0]!
        : `BLOCKED: attempted to run outside the current target set: ${validation.blocked.join(', ')}`;
    return runtime.blockedResult(toolName, validation.blocked, reason);
  }
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  if (!command) return runtime.blockedResult(toolName, validation.hosts, 'command must be a non-empty string');
  const sudo = input.sudo === true;
  const requestedTimeout = typeof input.timeout === 'number' && input.timeout > 0 ? input.timeout * 1000 : options.config.commandTimeoutMs;
  const timeoutMs = Math.max(1000, Math.min(requestedTimeout, Math.max(options.config.commandTimeoutMs, 1000) * 5));
  const connected: string[] = [];
  const skipped: string[] = [];
  for (const host of validation.hosts) {
    const status = options.sessions.status(host);
    if (status === 'connected') connected.push(host);
    else skipped.push(host);
  }
  const profiles = connected.map((host) => options.targets.profile(host));

  // A shell command must match the target's language. File operations passed
  // through `execute` are transport-level (SFTP) and may span families.
  if (!meta?.execute) {
    const unresolvedHosts = connected.filter((_host, index) => !profiles[index]!.resolved);
    if (unresolvedHosts.length > 0) {
      return runtime.blockedResult(
        toolName,
        connected,
        `Platform detection has not completed for ${unresolvedHosts.join(', ')}. Set platform/shell or retry auto-detection.`,
      );
    }
    const unsupported = profiles.find((profile) => !profile.supportsExec);
    if (unsupported) {
      return runtime.blockedResult(
        toolName,
        connected,
        `Target profile ${profileLabel(unsupported)} does not support command execution.`,
      );
    }
    const familyError = mixedFamilyError(profiles);
    if (familyError) return runtime.blockedResult(toolName, connected, familyError);
    const noSudo = sudo ? profiles.find((profile) => !profile.supportsSudo) : undefined;
    if (noSudo) {
      return runtime.blockedResult(
        toolName,
        connected,
        `sudo is not supported on ${profileLabel(noSudo)}.`,
      );
    }
  }

  const assessed = assessCommand(runtime, command, connected, sudo);
  const { sensitivePath } = assessed;
  const baseRisk: RiskAssessment = meta?.risk
    ? {
        level: meta.risk,
        description: meta.reason ?? 'Explicit operation risk',
        ruleId: 'explicit',
        known: true,
      }
    : assessed.assessment;
  const risk: RiskLevel = meta?.risk ?? baseRisk.level;
  const capabilities = meta?.capabilities ?? assessed.capabilities;
  if (connected.length === 0) {
    const skippedResults = runtime.skippedResults(validation.hosts, 'Host is not connected');
    for (const skippedResult of skippedResults) {
      runtime.emit({
        type: 'host-complete',
        result: runtime.makeSkipped(skippedResult.host, command, risk, 'Host is not connected'),
      });
    }
    return {
      tool: toolName,
      ok: false,
      summary: `No connected hosts. Skipped: ${validation.hosts.join(', ')}`,
      results: skippedResults,
    };
  }

  const approval = await options.approvals.approveCommand(
    command,
    risk,
    connected,
    context.signal,
    meta?.reason ?? approvalReason(baseRisk, sensitivePath),
    capabilities,
    // File tools pass a label instead of a shell command, so they are never allowed ahead of time.
    meta
      ? undefined
      : {
          taskId: context.taskId,
          changes: baseRisk.grants ?? [],
          offer: context.singleAction !== true,
          command,
        },
  );
  const audit = (host: string, entry: Partial<ToolAuditOptions>): Promise<void> =>
    auditTool(runtime, context, {
      host,
      command,
      risk,
      approvalSource: approval.source,
      action: auditAction,
      scope: 'remote',
      rule: baseRisk.ruleId,
      ...(approval.rule ? { policyRule: approval.rule } : {}),
      capabilities,
      ...(meta?.path !== undefined ? { path: meta.path } : {}),
      ...entry,
    });
  if (!approval.approved) {
    for (const host of connected) {
      await audit(host, { decision: 'deny' });
    }
    runtime.emit({
      type: 'blocked',
      name: toolName,
      reason: approval.reason ?? 'Approval denied',
      hosts: validation.hosts,
    });
    return {
      tool: toolName,
      ok: false,
      summary: `Command was not executed: ${approval.reason ?? 'not approved'}`,
      results: runtime.skippedResults(validation.hosts, approval.reason ?? 'Approval denied'),
      denied: true,
      data: { risk, approvalSource: approval.source, classification: baseRisk, capabilities },
    };
  }

  // Prompt before starting any host so a cancelled prompt never leaves a partial run.
  if (sudo) await prepareSudo(runtime, connected, context.signal);

  const failFast = options.config.failFast;
  const background = input.background === true;
  if (background && meta?.execute) {
    return runtime.blockedResult(toolName, connected, 'background is not supported for this operation');
  }
  const abort = new AbortController();
  const combinedSignal = AbortSignal.any ? AbortSignal.any([context.signal, abort.signal]) : context.signal;
  const results: CommandResult[] = [];
  let abortedForFailFast = false;

  const executed = await mapLimit(connected, options.config.concurrency, async (host, index) => {
    const profile = profiles[index]!;
    if (combinedSignal.aborted) {
      const skippedResult = runtime.makeSkipped(host, command, risk, 'Cancelled before execution');
      runtime.emit({ type: 'host-complete', result: skippedResult });
      return skippedResult;
    }
    const startedAt = new Date().toISOString();
    runtime.emit({ type: 'host-start', name: toolName, host, command: options.redactor.redact(command) });
    let sudoAccess: SudoAccess | undefined;
    try {
      if (sudo) sudoAccess = await options.sudo.access(host, combinedSignal);
    } catch (error) {
      const result = runtime.makeErrorResult(host, command, risk, startedAt, (error as Error).message);
      runtime.emit({ type: 'host-complete', result });
      if (failFast) abort.abort();
      return result;
    }
    try {
      const spec = {
        taskId: context.taskId,
        host,
        command,
        displayCommand: options.redactor.redact(command),
        redact: (text: string) => options.redactor.redact(text),
        risk,
        platform: profile.platform,
        timeoutMs,
        ...(options.config.maxCaptureBytes ? { maxCaptureBytes: options.config.maxCaptureBytes } : {}),
        ...(sudoAccess ? { sudo: sudoAccess } : {}),
        ...(meta?.execute ? { execute: () => meta.execute!(host) } : {}),
        signal: combinedSignal,
        onStdout: (chunk: string) =>
          runtime.emit({ type: 'host-data', host, stream: 'stdout', chunk: options.redactor.redact(chunk) }),
        onStderr: (chunk: string) =>
          runtime.emit({ type: 'host-data', host, stream: 'stderr', chunk: options.redactor.redact(chunk) }),
      };
      if (background) {
        const started = runtime.runs.start(spec);
        const result: CommandResult = {
          host,
          command: options.redactor.redact(command),
          risk,
          runId: started.runId,
          background: true,
          exitCode: 0,
          stdout: `Started background run ${started.runId}. Use job_wait to wait for it or job_output to read output.`,
          stderr: '',
          durationMs: 0,
          timedOut: false,
          remoteKilled: false,
          skipped: false,
          startedAt,
          endedAt: new Date().toISOString(),
        };
        runtime.emit({ type: 'host-complete', result });
        await audit(host, { decision: 'allow', ts: result.endedAt });
        void started.done
          .then((final) =>
            audit(host, { decision: 'allow', exitCode: final.exitCode, durationMs: final.durationMs, timedOut: final.timedOut }),
          )
          .catch(() => {});
        return result;
      }
      const execResult = await runtime.runs.run(spec);
      if (sudoAccess && execResult.exitCode !== 0 && isSudoPasswordError(execResult.stderr)) options.sudo.clear(host);
      const result: CommandResult = {
        host,
        command: options.redactor.redact(command),
        risk,
        runId: execResult.runId,
        exitCode: execResult.exitCode,
        ...(execResult.signal ? { signal: execResult.signal } : {}),
        stdout: options.redactor.redact(execResult.stdout),
        stderr: options.redactor.redact(execResult.stderr),
        ...(execResult.stdoutTruncated ? { stdoutTruncated: true } : {}),
        ...(execResult.stderrTruncated ? { stderrTruncated: true } : {}),
        ...(execResult.stdoutBytes !== undefined ? { stdoutBytes: execResult.stdoutBytes } : {}),
        ...(execResult.stderrBytes !== undefined ? { stderrBytes: execResult.stderrBytes } : {}),
        durationMs: execResult.durationMs,
        timedOut: execResult.timedOut,
        remoteKilled: execResult.remoteKilled,
        skipped: false,
        startedAt,
        endedAt: new Date().toISOString(),
      };
      runtime.emit({ type: 'host-complete', result });
      runtime.noteCommandResult(result);
      await audit(host, { decision: 'allow', ts: result.endedAt, exitCode: execResult.exitCode, durationMs: execResult.durationMs, timedOut: execResult.timedOut });
      if (failFast && (execResult.exitCode !== 0 || execResult.timedOut)) {
        abortedForFailFast = true;
        abort.abort();
      }
      return result;
    } catch (error) {
      const result = runtime.makeErrorResult(host, command, risk, startedAt, options.redactor.redact((error as Error).message));
      runtime.emit({ type: 'host-complete', result });
      runtime.noteCommandResult(result);
      await audit(host, { decision: 'allow', ts: result.endedAt, durationMs: result.durationMs });
      if (failFast) {
        abortedForFailFast = true;
        abort.abort();
      }
      return result;
    }
  });
  results.push(...executed);
  for (const host of skipped) {
    const result = runtime.makeSkipped(host, command, risk, 'Host is not connected');
    results.push(result);
    runtime.emit({ type: 'host-complete', result });
  }

  const ordered = validation.hosts.map((host) => results.find((result) => result.host === host)!).filter(Boolean);
  const anyFailed = ordered.some((result) => !result.skipped && (result.exitCode !== 0 || result.timedOut || result.error));
  const toolResults: ToolHostResult[] = await Promise.all(
    ordered.map((result) => runtime.toToolHostResult(result, context)),
  );
  const startedBackground = ordered.filter((item) => item.background === true).length;
  const summary = startedBackground > 0
    ? `Started ${startedBackground} background job(s); use job_wait with the run_id to wait for them, or job_output to read output`
    : `${ordered.length} host(s): ${toolResults.filter((item) => item.status === 'ok').length} ok, ${
        toolResults.filter((item) => item.status === 'failed' || item.status === 'timeout').length
      } failed, ${toolResults.filter((item) => item.status === 'skipped').length} skipped${
        abortedForFailFast ? ' (fail-fast aborted remaining hosts)' : ''
      }`;
  const result: ToolResult = {
    tool: toolName,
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
  return result;
}
