import type { ExecResult } from '../../core/types.js';
import type { ToolHostResult, ToolResult } from './types.js';

export function skippedHostResult(host: string, reason: string): ToolHostResult {
  return {
    host,
    status: 'skipped',
    exitCode: null,
    durationMs: 0,
    stdout: '',
    stderr: '',
    skippedReason: reason,
  };
}

export function blockedHostResult(host: string, reason: string): ToolHostResult {
  return {
    host,
    status: 'blocked',
    exitCode: null,
    durationMs: 0,
    stdout: '',
    stderr: '',
    skippedReason: reason,
  };
}

export function failedHostResult(host: string, started: number, error: unknown): ToolHostResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    host,
    status: 'failed',
    exitCode: null,
    durationMs: Date.now() - started,
    stdout: '',
    stderr: '',
    error: message,
  };
}

export function localBlockedResult(tool: string, reason: string): ToolResult {
  return {
    tool,
    ok: false,
    summary: reason,
    results: [blockedHostResult('local', reason)],
  };
}

export function localToolResult(
  tool: string,
  summary: string,
  text: string,
  started: number,
  ok = true,
): ToolResult {
  return {
    tool,
    ok,
    summary,
    results: [
      {
        host: 'local',
        status: ok ? 'ok' : 'failed',
        exitCode: ok ? 0 : 1,
        durationMs: Date.now() - started,
        stdout: text,
        stderr: '',
      },
    ],
  };
}

/** Result of a successful SFTP operation that runs in place of a command. */
export function sftpResult(stdout: string, started: number): ExecResult {
  return {
    exitCode: 0,
    stdout,
    stderr: '',
    durationMs: Date.now() - started,
    timedOut: false,
    remoteKilled: false,
  };
}
