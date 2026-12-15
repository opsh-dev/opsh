import type { RiskLevel } from '../../config/types.js';
import type { AuditAction, Capability, CommandResult, ExecResult } from '../../core/types.js';
import { mixedFamilyError, profileLabel } from '../../core/profile.js';
import { commandCapabilities } from '../../safety/capabilities.js';
import { findSensitiveReadPath } from '../../safety/paths.js';
import { maxAssessment, type RiskAssessment } from '../../safety/risk.js';
import { mapLimit } from '../../util/mapLimit.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult, ToolHostResult } from './types.js';

/** Why the operator is asked to approve a command. */
function approvalReason(
  assessment: RiskAssessment,
  sudo: boolean,
  sensitivePath: string | undefined,
): string {
  const reasons: string[] = [];
  if (sudo && assessment.level === 'read-only') reasons.push('Runs with sudo');
  if (sensitivePath) reasons.push(`Reads a sensitive file: ${sensitivePath}`);
  if (reasons.length > 0) return reasons.join('; ');
  return (assessment.known ? undefined : assessment.reason) ?? assessment.description;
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
        await runtime.writeAudit({
          ts: new Date().toISOString(),
          taskId: context.taskId,
          host,
          command: options.redactor.redact(attempted),
          risk: attemptedRisk,
          approvalSource: 'policy',
          exitCode: null,
          durationMs: 0,
          timedOut: false,
          userPrompt: options.redactor.redact(context.prompt),
          cwd: options.cwd ?? process.cwd(),
          action: auditAction,
          decision: 'deny',
          rule: 'target.containment',
          scope: 'remote',
          capabilities: meta?.capabilities ?? commandCapabilities(),
          ...(context.planHash ? { planHash: context.planHash } : {}),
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

  const baseRisk: RiskAssessment = meta?.risk
    ? {
        level: meta.risk,
        description: meta.reason ?? 'Explicit operation risk',
        ruleId: 'explicit',
        known: true,
      }
    : maxAssessment(connected.map((_host, index) => options.classifier.classify(command, profiles[index])));
  const risk: RiskLevel =
    meta?.risk ??
    (sudo ? (baseRisk.level === 'read-only' ? 'modifying' : baseRisk.level) : baseRisk.level);
  const sensitivePath =
    connected.length > 0
      ? connected
          .map((_host, index) => findSensitiveReadPath(command, profiles[index]!.platform))
          .find((value): value is string => value !== undefined)
      : findSensitiveReadPath(command);
  const capabilities =
    meta?.capabilities ??
    commandCapabilities({
      sudo,
      egress: baseRisk.ruleId === 'egress',
      sensitiveRead: sensitivePath !== undefined,
    });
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
    meta?.reason ?? approvalReason(baseRisk, sudo, sensitivePath),
    capabilities,
  );
  if (!approval.approved) {
    for (const host of connected) {
      await runtime.writeAudit({
        ts: new Date().toISOString(),
        taskId: context.taskId,
        host,
        command: options.redactor.redact(command),
        risk,
        approvalSource: approval.source,
        exitCode: null,
        durationMs: 0,
        timedOut: false,
        userPrompt: options.redactor.redact(context.prompt),
        cwd: options.cwd ?? process.cwd(),
        action: auditAction,
        scope: 'remote',
        decision: 'deny',
        rule: baseRisk.ruleId,
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        capabilities,
        ...(context.planHash ? { planHash: context.planHash } : {}),
      });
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
      data: { risk, approvalSource: approval.source, classification: baseRisk, capabilities },
    };
  }

  if (sudo) {
    // Prompt before starting any host so a cancelled prompt never leaves a partial run.
    for (const host of connected) await options.sudo.getPassword(host, context.signal);
  }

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
    let sudoPassword: string | undefined;
    try {
      if (sudo) sudoPassword = await options.sudo.getPassword(host, combinedSignal);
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
        risk,
        platform: profile.platform,
        timeoutMs,
        ...(options.config.maxCaptureBytes ? { maxCaptureBytes: options.config.maxCaptureBytes } : {}),
        ...(sudoPassword ? { sudoPassword } : {}),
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
        await runtime.writeAudit({
          ts: result.endedAt,
          taskId: context.taskId,
          host,
          command: options.redactor.redact(command),
          risk,
          approvalSource: approval.source,
          exitCode: null,
          durationMs: 0,
          timedOut: false,
          userPrompt: options.redactor.redact(context.prompt),
          cwd: options.cwd ?? process.cwd(),
          action: auditAction,
          scope: 'remote',
          decision: 'allow',
          rule: baseRisk.ruleId,
          ...(approval.rule ? { policyRule: approval.rule } : {}),
          capabilities,
          ...(context.planHash ? { planHash: context.planHash } : {}),
        });
        void started.done
          .then((final) =>
            runtime.writeAudit({
              ts: new Date().toISOString(),
              taskId: context.taskId,
              host,
              command: options.redactor.redact(command),
              risk,
              approvalSource: approval.source,
              exitCode: final.exitCode,
              durationMs: final.durationMs,
              timedOut: final.timedOut,
              userPrompt: options.redactor.redact(context.prompt),
              cwd: options.cwd ?? process.cwd(),
              action: auditAction,
              scope: 'remote',
              decision: 'allow',
              rule: baseRisk.ruleId,
              ...(approval.rule ? { policyRule: approval.rule } : {}),
              capabilities,
              ...(context.planHash ? { planHash: context.planHash } : {}),
            }),
          )
          .catch(() => {});
        return result;
      }
      const execResult = await runtime.runs.run(spec);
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
      await runtime.writeAudit({
        ts: result.endedAt,
        taskId: context.taskId,
        host,
        command: options.redactor.redact(command),
        risk,
        approvalSource: approval.source,
        exitCode: execResult.exitCode,
        durationMs: execResult.durationMs,
        timedOut: execResult.timedOut,
        userPrompt: options.redactor.redact(context.prompt),
        cwd: options.cwd ?? process.cwd(),
        action: auditAction,
        scope: 'remote',
        decision: 'allow',
        rule: baseRisk.ruleId,
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        capabilities,
        ...(context.planHash ? { planHash: context.planHash } : {}),
      });
      if (failFast && (execResult.exitCode !== 0 || execResult.timedOut)) {
        abortedForFailFast = true;
        abort.abort();
      }
      return result;
    } catch (error) {
      const result = runtime.makeErrorResult(host, command, risk, startedAt, options.redactor.redact((error as Error).message));
      runtime.emit({ type: 'host-complete', result });
      runtime.noteCommandResult(result);
      await runtime.writeAudit({
        ts: result.endedAt,
        taskId: context.taskId,
        host,
        command: options.redactor.redact(command),
        risk,
        approvalSource: approval.source,
        exitCode: null,
        durationMs: result.durationMs,
        timedOut: false,
        userPrompt: options.redactor.redact(context.prompt),
        cwd: options.cwd ?? process.cwd(),
        action: auditAction,
        scope: 'remote',
        decision: 'allow',
        rule: baseRisk.ruleId,
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        capabilities,
        ...(context.planHash ? { planHash: context.planHash } : {}),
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
