import { describe, expect, it, vi } from 'vitest';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { killRecordedRun } from '../../../src/tools/runs/kill.js';

describe('killRecordedRun', () => {
  it('does not report a sudo run as gone when the host cannot list processes', async () => {
    const exec = vi.fn(async () => ({
      exitCode: 127,
      stdout: '',
      stderr: 'sh: ps: not found',
      timedOut: false,
      remoteKilled: false,
      durationMs: 1,
    }));
    const record = {
      id: 'run_test',
      taskId: 'task',
      host: 'web-01',
      command: 'sleep 300',
      risk: 'modifying' as const,
      timeoutMs: 60_000,
      sudo: true as const,
      ownerPid: 1,
      startedAt: new Date().toISOString(),
      status: 'interrupted' as const,
      pid: 42,
    };
    const sudo = new InMemorySudo(async () => '', async () => true);
    await expect(killRecordedRun(exec, record, sudo)).rejects.toThrow('may still be running');
    // Nothing was signalled.
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
