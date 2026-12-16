import { spawn } from 'node:child_process';
import { resolveTargetProfile } from '../../core/profile.js';
import { localReadConcern } from '../../safety/localReads.js';
import { auditTool } from './audit.js';
import { runCommand as runRemoteCommand } from './commands.js';
import { persistOutput } from './outputs.js';
import { localBlockedResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { operationTimeout, resolveScope, textInput } from './scope.js';
import type { ToolContext, ToolResult } from './types.js';

const DEFAULT_CAPTURE_BYTES = 1_048_576;

interface LocalProcessOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  truncated: boolean;
}

/** Run one local shell command in the workspace with timeout and tree kill. */
function runLocalProcess(
  command: string,
  cwd: string,
  timeoutMs: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<LocalProcessOutcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    const cap = Math.max(1_024, maxBytes);
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: (error as Error).message,
        timedOut: false,
        cancelled: false,
        durationMs: 0,
        truncated: false,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let stopped = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let forceTimer: NodeJS.Timeout | undefined;

    const kill = (signalName: NodeJS.Signals): void => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } catch {
          // The process may have exited between the check and the kill.
        }
        child.kill();
        return;
      }
      try {
        process.kill(-child.pid, signalName);
      } catch {
        try {
          child.kill(signalName);
        } catch {
          // Already gone.
        }
      }
    };

    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      kill('SIGTERM');
      forceTimer = setTimeout(() => kill('SIGKILL'), 1_500);
      forceTimer.unref?.();
    };

    const append = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      const current = stream === 'stdout' ? stdout : stderr;
      if (Buffer.byteLength(current, 'utf8') >= cap) {
        truncated = true;
        return;
      }
      const remaining = cap - Buffer.byteLength(current, 'utf8');
      const slice = Buffer.from(text, 'utf8').subarray(0, remaining).toString('utf8');
      if (slice.length < text.length) truncated = true;
      if (stream === 'stdout') stdout += slice;
      else stderr += slice;
    };

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceTimer) clearTimeout(forceTimer);
      signal.removeEventListener('abort', onAbort);
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        cancelled,
        durationMs: Date.now() - started,
        truncated,
      });
    };

    const onAbort = (): void => {
      cancelled = true;
      stop();
    };

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));
    child.once('error', (error) => {
      stderr += error.message;
      finish(null);
    });
    child.once('close', (code) => finish(code));

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    timeoutTimer.unref?.();

    if (signal.aborted) {
      cancelled = true;
      stop();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function localShellPlatform(): 'windows' | 'darwin' | 'freebsd' | 'linux' {
  if (process.platform === 'win32') return 'windows';
  return process.platform === 'darwin' || process.platform === 'freebsd' ? process.platform : 'linux';
}

/** Run one shell command locally, after approval unless it is a contained read, with timeout/kill. */
async function runLocalCommand(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = context.workspace;
  if (!workspace) return localBlockedResult('run_command', 'No local workspace is active.');
  const command = textInput(input, 'command');
  if (!command) return localBlockedResult('run_command', 'command must be a non-empty string');
  if (input.sudo === true) {
    return localBlockedResult('run_command', 'sudo is only supported for remote hosts.');
  }
  const timeoutMs = operationTimeout(runtime, input);
  const platform = localShellPlatform();
  // Windows runs local commands through cmd.exe, which no classifier covers.
  const risk = runtime.options.classifier.classify(
    command,
    resolveTargetProfile(platform === 'windows' ? { platform, shell: 'cmd' } : { platform }),
  );
  try {
    const concern =
      risk.level === 'read-only'
        ? await localReadConcern(command, workspace.root, platform)
        : risk.known
          ? risk.description
          : (risk.reason ?? risk.description);
    const approval = await runtime.options.approvals.approveLocalExec(
      command,
      workspace.root,
      risk.level,
      context.signal,
      concern,
    );
    const audit = (entry: Partial<LocalProcessOutcome> & { decision: 'allow' | 'deny' }): Promise<void> =>
      auditTool(runtime, context, {
        host: 'local',
        scope: 'local',
        command: `run_command ${command}`,
        risk: risk.level,
        approvalSource: approval.source,
        exitCode: entry.exitCode ?? null,
        durationMs: entry.durationMs ?? 0,
        timedOut: entry.timedOut ?? false,
        action: 'exec',
        decision: entry.decision,
        path: '.',
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
      });
    if (!approval.approved) {
      await audit({ decision: 'deny' });
      return localBlockedResult('run_command', approval.reason ?? 'Local command denied');
    }
    const outcome = await runLocalProcess(
      command,
      workspace.root,
      timeoutMs,
      runtime.options.config.maxCaptureBytes ?? DEFAULT_CAPTURE_BYTES,
      context.signal,
    );
    await audit({ ...outcome, decision: 'allow' });
    const ok = outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled;
    const summary = outcome.timedOut
      ? `Local command timed out after ${timeoutMs} ms`
      : outcome.cancelled
        ? 'Local command cancelled'
        : ok
          ? `Local command exited 0 in ${outcome.durationMs} ms`
          : `Local command exited ${outcome.exitCode ?? 'without a status'}`;
    const redactedStdout = runtime.options.redactor.redact(outcome.stdout);
    const redactedStderr = runtime.options.redactor.redact(outcome.stderr);
    const outputId = await persistOutput(runtime, {
      taskId: context.taskId,
      host: 'local',
      command,
      stdout: redactedStdout,
      stderr: redactedStderr,
      truncated: outcome.truncated,
    });
    const result = {
      host: 'local',
      status: outcome.timedOut ? ('timeout' as const) : ok ? ('ok' as const) : ('failed' as const),
      exitCode: outcome.exitCode,
      durationMs: outcome.durationMs,
      stdout: redactedStdout,
      stderr: redactedStderr,
      truncated: outcome.truncated,
      ...(outputId ? { outputId } : {}),
      ...(outcome.timedOut ? { error: 'timed out' } : {}),
    };
    return {
      tool: 'run_command',
      ok,
      summary,
      results: [result],
    };
  } catch (error) {
    return localBlockedResult('run_command', runtime.options.redactor.redact((error as Error).message));
  }
}

/** Route one command to the workspace shell or to the target hosts. */
export async function runCommand(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return runtime.blockedResult('run_command', [], scope.error);
  if (scope.scope === 'remote') {
    return runRemoteCommand(runtime, { ...input, hosts: scope.hosts }, context);
  }
  if (input.background === true) {
    return runtime.blockedResult('run_command', [], 'background is supported only for remote commands');
  }
  return runLocalCommand(runtime, input, context);
}
