import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../../src/core/types.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { ToolExecutor, type ToolExecutorOptions } from '../../../src/tools/executor.js';
import { targetRuntime } from '../../support/targets.js';

function executor(): ToolExecutor {
  return new ToolExecutor({
    sessions: {} as ToolExecutorOptions['sessions'],
    classifier: {} as ToolExecutorOptions['classifier'],
    approvals: {} as ToolExecutorOptions['approvals'],
    audit: {} as ToolExecutorOptions['audit'],
    redactor: new Redactor(),
    sudo: {} as ToolExecutorOptions['sudo'],
    config: {
      concurrency: 1,
      maxOutputBytes: 16_384,
      commandTimeoutMs: 1_000,
      failFast: false,
    },
    targets: targetRuntime([]),
  });
}

function result(overrides: Partial<CommandResult> = {}): CommandResult {
  return {
    host: 'web-01',
    command: 'uptime',
    risk: 'read-only',
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    durationMs: 5,
    timedOut: false,
    remoteKilled: false,
    skipped: false,
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:00.005Z',
    ...overrides,
  };
}

describe('captured output metadata', () => {
  it('leaves a normal result untruncated', async () => {
    const host = await executor().toToolHostResult(result({ stdoutBytes: 2, stderrBytes: 0 }));
    expect(host.truncated).toBeUndefined();
    expect(host.stdout).toBe('ok');
  });

  it('reports the original size when the capture ceiling dropped bytes', async () => {
    const host = await executor().toToolHostResult(
      result({
        stdout: 'head\n… omitted …\ntail',
        stdoutTruncated: true,
        stdoutBytes: 2_000_000,
        stderrBytes: 0,
      }),
    );
    expect(host.truncated).toBe(true);
    expect(host.originalBytes).toBe(2_000_000);
  });

  it('combines stdout and stderr sizes when both are present', async () => {
    const host = await executor().toToolHostResult(
      result({
        stdout: 'out',
        stderr: 'err',
        stdoutTruncated: true,
        stdoutBytes: 1_500,
        stderrBytes: 500,
      }),
    );
    expect(host.truncated).toBe(true);
    expect(host.originalBytes).toBe(2_000);
  });
});
