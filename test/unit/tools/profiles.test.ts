import { describe, expect, it, vi } from 'vitest';
import type { AuditEntry, ConnectionStatus, ExecOptions, ExecResult } from '../../../src/core/types.js';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { ApprovalManager, AutoApprover } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { RiskClassifier } from '../../../src/safety/risk.js';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';
import type { HostConfig } from '../../../src/config/types.js';

function setup(hosts: HostConfig[]) {
  const redactor = new Redactor();
  const classifier = new RiskClassifier(DEFAULT_RISK_RULES);
  const approvals = new ApprovalManager({
    config: { profile: 'build' },
    redactor,
    approver: new AutoApprover(true),
  });
  const exec = vi.fn(
    async (_host: string, command: string, _options: ExecOptions): Promise<ExecResult> => ({
      exitCode: 0,
      stdout: `ran ${command}`,
      stderr: '',
      timedOut: false,
      remoteKilled: false,
      durationMs: 1,
    }),
  );
  const sessions = {
    status: () => 'connected' as ConnectionStatus,
    exec,
    readFile: vi.fn(async () => ({ content: 'old', truncated: false, size: 3, mode: 0o644 })),
    writeFileAtomic: vi.fn(async () => ({})),
    writeFile: vi.fn(async () => undefined),
    listDirectory: vi.fn(async () => []),
    deletePath: vi.fn(async () => undefined),
    movePath: vi.fn(async () => undefined),
    makeDirectory: vi.fn(async () => undefined),
  };
  const audit = { append: vi.fn(async (_entry: AuditEntry) => {}) };
  const executor = new ToolExecutor({
    sessions,
    classifier,
    approvals,
    audit: audit as never,
    redactor,
    sudo: new InMemorySudo(async () => 'sudo-password'),
    config: {
      concurrency: 1,
      maxOutputBytes: 1_000_000,
      maxCaptureBytes: 1_000_000,
      commandTimeoutMs: 5_000,
      failFast: false,
    },
    targets: targetRuntime(hosts),
  });
  const context: ToolContext = {
    taskId: 'task-profiles',
    prompt: 'profile work',
    targetExpression: hosts.map((entry) => entry.name).join(','),
    targetHosts: hosts.map((entry) => entry.name),
    targetSet: new Set(hosts.map((entry) => entry.name)),
    signal: new AbortController().signal,
  };
  return { executor, context, exec, sessions, audit };
}

describe('target-profile enforcement in tool calls', () => {
  it('refuses a command that mixes POSIX and Windows targets', async () => {
    const { executor, context, exec } = setup([
      host('web-01'),
      host('win-dc', { platform: 'windows' }),
    ]);
    const result = await executor.runCommand(
      { scope: 'remote', hosts: ['web-01', 'win-dc'], command: 'df -h' },
      context,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('mixed command languages');
    expect(exec).not.toHaveBeenCalled();
  });

  it('uses the PowerShell classifier and leaves the command intact', async () => {
    const { executor, context, exec } = setup([host('win-dc', { platform: 'windows' })]);
    const result = await executor.runCommand(
      { scope: 'remote', hosts: ['win-dc'], command: 'Get-Date' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(exec).toHaveBeenCalledWith('win-dc', 'Get-Date', expect.objectContaining({}));
  });

  it('reports the real classifier rule for a read-only command', async () => {
    const { executor, context, audit } = setup([host('web-01')]);
    const result = await executor.runCommand(
      { scope: 'remote', hosts: ['web-01'], command: 'df -h' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(result.data?.classification).toMatchObject({
      level: 'read-only',
      ruleId: 'safe-command',
      description: 'Read-only command',
    });
    expect(audit.append.mock.calls[0]?.[0]?.rule).toBe('safe-command');
  });

  it('fails closed for cmd.exe and vendor sudo', async () => {
    const cmd = setup([host('cmdbox', { platform: 'windows', shell: 'cmd' })]);
    const blocked = await cmd.executor.runCommand(
      { scope: 'remote', hosts: ['cmdbox'], command: 'dir C:\\' },
      cmd.context,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.summary).toContain('does not support command execution');

    const vendor = setup([host('edge', { platform: 'ios' })]);
    const sudo = await vendor.executor.runCommand(
      { scope: 'remote', hosts: ['edge'], command: 'show version', sudo: true },
      vendor.context,
    );
    expect(sudo.ok).toBe(false);
    expect(sudo.summary).toContain('sudo is not supported');
  });

  it('has no SFTP file tools on vendor targets', async () => {
    const { executor, context } = setup([host('edge', { platform: 'junos' })]);
    const listed = await executor.listFiles(
      { scope: 'remote', hosts: ['edge'], path: '/' },
      context,
    );
    expect(listed.ok).toBe(false);
    expect(listed.summary).toContain('no SFTP file access');
  });

  it('fails closed while an auto host is still undetected', async () => {
    const { executor, context, exec } = setup([host('auto-01', { platform: 'auto' })]);
    const result = await executor.runCommand(
      { scope: 'remote', hosts: ['auto-01'], command: 'df -h' },
      context,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Platform detection has not completed');
    expect(exec).not.toHaveBeenCalled();

    const listed = await executor.listFiles(
      { scope: 'remote', hosts: ['auto-01'], path: '/' },
      context,
    );
    expect(listed.ok).toBe(false);
    expect(listed.summary).toContain('no SFTP file access');
  });

  it('treats a Windows system path as a critical write', async () => {
    const { executor, context, sessions } = setup([host('win-dc', { platform: 'windows' })]);
    const result = await executor.writeFile(
      {
        scope: 'remote',
        hosts: ['win-dc'],
        path: 'C:\\Windows\\System32\\drivers\\etc\\hosts',
        content: '127.0.0.1 localhost\n',
      },
      context,
    );
    expect(result.ok).toBe(true);
    expect(sessions.writeFileAtomic).toHaveBeenCalled();
  });
});
