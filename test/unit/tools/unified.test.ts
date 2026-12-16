import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest, Approver, AuditEntry, ConnectionStatus, ExecOptions, ExecResult } from '../../../src/core/types.js';
import { Workspace } from '../../../src/core/workspace.js';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { ApprovalManager, AutoApprover } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { RiskClassifier } from '../../../src/safety/risk.js';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import { toolsForMode } from '../../../src/tools/registry.js';
import type { ToolContext, ToolStreamEvent } from '../../../src/tools/executor/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

const dirs: string[] = [];

async function setup(profile: 'build' | 'plan' = 'build', target = host('web-01'), approve: boolean | Approver = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-unified-'));
  dirs.push(root);
  await fs.writeFile(path.join(root, 'a.txt'), 'hello\n');
  const workspace = new Workspace(root);
  const redactor = new Redactor();
  const classifier = new RiskClassifier(DEFAULT_RISK_RULES);
  const approvals = new ApprovalManager({
    config: { profile },
    redactor,
    approver: typeof approve === 'boolean' ? new AutoApprover(approve) : approve,
  });
  const commands: string[] = [];
  const audits: AuditEntry[] = [];
  const events: ToolStreamEvent[] = [];
  const directoryEntries = [
    {
      name: 'a.txt',
      longname: '-rw-r--r-- 1 1000 1000 3 Jan 1 00:00 a.txt',
      size: 3,
      mode: 0o644,
      uid: 1000,
      gid: 1000,
      mtimeMs: 1_700_000_000_000,
      isDirectory: false,
      isSymbolicLink: false,
    },
  ];
  const sessions = {
    status: () => 'connected' as ConnectionStatus,
    exec: vi.fn(async (_host: string, command: string, _options: ExecOptions): Promise<ExecResult> => {
      commands.push(command);
      if (command.startsWith('find ')) {
        return {
          exitCode: 0,
          stdout: '/srv/a.txt\n',
          stderr: '',
          timedOut: false,
          remoteKilled: false,
          durationMs: 1,
        };
      }
      if (command.startsWith('grep ')) {
        return {
          exitCode: 0,
          stdout: '/srv/a.txt\0' + '1:remote content\n',
          stderr: '',
          timedOut: false,
          remoteKilled: false,
          durationMs: 1,
        };
      }
      return {
        exitCode: 0,
        stdout: `ran ${command}`,
        stderr: '',
        timedOut: false,
        remoteKilled: false,
        durationMs: 1,
      };
    }),
    readFile: vi.fn(async (_host: string, _path: string, maxBytes: number, _timeout?: number, offset = 0) => {
      const full = 'remote content';
      const content = full.slice(offset, offset + maxBytes);
      return {
        content,
        truncated: offset + content.length < full.length,
        size: full.length,
        mode: 0o644,
      };
    }),
    writeFile: vi.fn(async () => undefined),
    writeFileAtomic: vi.fn(async () => ({})),
    listDirectory: vi.fn(async () => directoryEntries),
    deletePath: vi.fn(async () => undefined),
    movePath: vi.fn(async () => undefined),
    makeDirectory: vi.fn(async () => undefined),
  };
  const executor = new ToolExecutor({
    sessions,
    classifier,
    approvals,
    audit: { append: async (entry: AuditEntry) => void audits.push(entry) } as never,
    redactor,
    sudo: new InMemorySudo(async () => 'sudo-password'),
    config: {
      concurrency: 1,
      maxOutputBytes: 1_000_000,
      maxCaptureBytes: 1_000_000,
      commandTimeoutMs: 5_000,
      failFast: false,
    },
    targets: targetRuntime([target]),
    onEvent: (event) => events.push(event),
  });
  const context: ToolContext = {
    taskId: 'task-unified',
    prompt: 'unified work',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    targetSet: new Set(['web-01']),
    signal: new AbortController().signal,
    workspace,
  };
  return { root, workspace, executor, context, commands, events, sessions, audits };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('unified scope operations', () => {
  it('offers glob and grep in plan mode', () => {
    const names = toolsForMode(true, true, false).map((tool) => tool.name);
    expect(names).toContain('glob');
    expect(names).toContain('grep');
    expect(names).not.toContain('write_file');
  });

  it('routes read_file and write_file by scope', async () => {
    const { root, executor, context, sessions } = await setup();

    const localRead = await executor.readFile({ scope: 'local', path: 'a.txt' }, context);
    expect(localRead.tool).toBe('read_file');
    expect(localRead.ok).toBe(true);
    expect(localRead.results[0]?.stdout).toContain('hello');

    const remoteRead = await executor.readFile(
      { scope: 'remote', hosts: ['web-01'], path: '/etc/app.conf' },
      context,
    );
    expect(remoteRead.tool).toBe('read_file');
    expect(remoteRead.ok).toBe(true);
    expect(sessions.readFile).toHaveBeenCalled();

    const localWrite = await executor.writeFile(
      { scope: 'local', path: 'b.txt', content: 'local body' },
      context,
    );
    expect(localWrite.tool).toBe('write_file');
    expect(localWrite.ok).toBe(true);
    expect(await fs.readFile(path.join(root, 'b.txt'), 'utf8')).toBe('local body');

    const remoteWrite = await executor.writeFile(
      { scope: 'remote', hosts: ['web-01'], path: '/tmp/b.txt', content: 'remote body' },
      context,
    );
    expect(remoteWrite.tool).toBe('write_file');
    expect(remoteWrite.ok).toBe(true);
    expect(sessions.writeFileAtomic).toHaveBeenCalled();
  });

  it('requires a scope when both local and remote work are possible', async () => {
    const { executor, context } = await setup();

    const missingScope = await executor.readFile({ path: 'a.txt' }, context);
    expect(missingScope.ok).toBe(false);
    expect(missingScope.summary).toMatch(/scope is required/i);

    const mixed = await executor.readFile(
      { scope: 'local', hosts: ['web-01'], path: 'a.txt' },
      context,
    );
    expect(mixed.ok).toBe(false);
    expect(mixed.summary).toMatch(/hosts is not valid/i);

    const legacy = await executor.readFile({ hosts: ['web-01'], path: '/etc/app.conf' }, context);
    expect(legacy.ok).toBe(true);
  });

  it('infers local scope in a local-only task when scope is omitted', async () => {
    const { executor, context } = await setup();
    const localOnly: ToolContext = {
      ...context,
      targetExpression: 'manual',
      targetHosts: [],
      targetSet: new Set(),
    };

    const read = await executor.readFile({ path: 'a.txt' }, localOnly);
    expect(read.ok).toBe(true);
    expect(read.results[0]?.stdout).toContain('hello');

    const listed = await executor.listFiles({}, localOnly);
    expect(listed.ok).toBe(true);
    expect(listed.results[0]?.stdout).toContain('a.txt');

    const remote = await executor.readFile({ scope: 'remote', path: 'a.txt' }, localOnly);
    expect(remote.ok).toBe(false);
    expect(remote.summary).toMatch(/no remote hosts are selected/i);
  });

  it('leaves tool lifecycle events to the agent layer', async () => {
    const { executor, context, events } = await setup();

    const read = await executor.readFile({ scope: 'local', path: 'a.txt' }, context);
    expect(read.ok).toBe(true);
    expect(events.filter((event) => event.type === 'tool-start' || event.type === 'tool-result')).toEqual([]);
  });

  it('truncates a large local file and supports reading from an offset', async () => {
    const { root, executor, context } = await setup();
    await fs.writeFile(path.join(root, 'big.txt'), '0123456789abcdefghij');

    const read = await executor.readFile(
      { scope: 'local', path: 'big.txt', max_bytes: 5, offset: 10 },
      context,
    );
    expect(read.ok).toBe(true);
    expect(read.results[0]?.stdout).toBe('abcde');
    expect(read.summary).toContain('offset 10');
    expect(read.summary).toContain('truncated');
  });

  it('searches local files with glob and grep', async () => {
    const { root, executor, context } = await setup();
    await fs.writeFile(path.join(root, 'match.ts'), 'export const needle = 1;\n');

    const globbed = await executor.glob(
      { scope: 'local', pattern: '**/*.ts' },
      context,
    );
    expect(globbed.ok).toBe(true);
    expect(globbed.results[0]?.stdout).toContain('match.ts');

    const grepped = await executor.grep(
      { scope: 'local', pattern: 'needle', literal: true, include: '**/*.ts' },
      context,
    );
    expect(grepped.ok).toBe(true);
    expect(grepped.results[0]?.stdout).toContain('match.ts');
    expect(grepped.results[0]?.stdout).toContain('Line 1:');
  });

  it('searches remote files with native glob and grep on Linux', async () => {
    const { executor, context } = await setup();

    const globbed = await executor.glob(
      { scope: 'remote', hosts: ['web-01'], pattern: '*.txt' },
      context,
    );
    expect(globbed.ok).toBe(true);
    expect(globbed.results[0]?.stdout).toContain('a.txt');

    const grepped = await executor.grep(
      { scope: 'remote', hosts: ['web-01'], pattern: 'remote', literal: true },
      context,
    );
    expect(grepped.ok).toBe(true);
    expect(grepped.results[0]?.stdout).toContain('a.txt');
    expect(grepped.results[0]?.stdout).toContain('remote content');
  });

  it('falls back to SFTP search on non-Linux targets', async () => {
    const { executor, context } = await setup('build', host('web-01', { platform: 'windows', shell: 'powershell' }));

    const globbed = await executor.glob(
      { scope: 'remote', hosts: ['web-01'], pattern: '*.txt' },
      context,
    );
    expect(globbed.ok).toBe(true);
    expect(globbed.results[0]?.stdout).toContain('a.txt');
  });

  it('deletes locally into the trash and moves or creates directories', async () => {
    const { root, executor, context } = await setup();

    const deleted = await executor.deleteFile({ scope: 'local', path: 'a.txt' }, context);
    expect(deleted.tool).toBe('delete_file');
    expect(deleted.ok).toBe(true);
    await expect(fs.access(path.join(root, 'a.txt'))).rejects.toThrow();
    expect(await fs.readdir(path.join(root, '.opsh', 'trash'))).toHaveLength(1);

    const made = await executor.mkdir({ scope: 'local', path: 'nested/dir' }, context);
    expect(made.tool).toBe('mkdir');
    expect(made.ok).toBe(true);

    await fs.writeFile(path.join(root, 'c.txt'), 'c');
    const moved = await executor.moveFile(
      { scope: 'local', from: 'c.txt', to: 'nested/dir/c.txt' },
      context,
    );
    expect(moved.tool).toBe('move_file');
    expect(moved.ok).toBe(true);
    expect(await fs.readFile(path.join(root, 'nested', 'dir', 'c.txt'), 'utf8')).toBe('c');

    await fs.mkdir(path.join(root, 'nonempty'));
    await fs.writeFile(path.join(root, 'nonempty', 'x'), 'x');
    const noRecursive = await executor.deleteFile(
      { scope: 'local', path: 'nonempty' },
      context,
    );
    expect(noRecursive.ok).toBe(false);
    expect(noRecursive.summary).toMatch(/recursive/i);

    const recursive = await executor.deleteFile(
      { scope: 'local', path: 'nonempty', recursive: true },
      context,
    );
    expect(recursive.ok).toBe(true);
  });

  it('audits the exit status of a local command', async () => {
    const { executor, context, audits } = await setup();
    const result = await executor.runCommand(
      { scope: 'local', command: 'node -e "process.exit(3)"' },
      context,
    );
    expect(result.ok).toBe(false);
    expect(audits.at(-1)).toMatchObject({ action: 'exec', decision: 'allow', exitCode: 3 });
  });

  it('runs local commands and blocks them in plan mode', async () => {
    const build = await setup();
    const result = await build.executor.runCommand(
      { scope: 'local', command: 'node -e "process.stdout.write(\'hello\')"' },
      build.context,
    );
    expect(result.tool).toBe('run_command');
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toContain('hello');

    const plan = await setup('plan');
    const blocked = await plan.executor.runCommand(
      { scope: 'local', command: 'node -e "process.stdout.write(\'hello\')"' },
      plan.context,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.summary).toMatch(/plan mode/i);
  });

  it.skipIf(process.platform === 'win32')('runs a contained local read without asking', async () => {
    const { executor, context, audits } = await setup('build', undefined, false);
    const result = await executor.runCommand({ scope: 'local', command: 'cat a.txt | wc -l' }, context);
    expect(result.ok).toBe(true);
    expect(audits.at(-1)).toMatchObject({ approvalSource: 'auto', policyRule: 'local.exec.readonly.allow' });
    expect((await executor.runCommand({ scope: 'local', command: 'cat /etc/hosts' }, context)).ok).toBe(false);
  });

  it('runs a proven read with sudo without asking, and still asks for a change', async () => {
    const { executor, context, commands } = await setup('build', undefined, false);
    const call = (command: string) =>
      executor.runCommand({ scope: 'remote', hosts: ['web-01'], command, sudo: true }, context);
    expect((await call('journalctl -u nginx -n 5')).ok).toBe(true);
    expect((await call('systemctl restart nginx')).ok).toBe(false);
    expect((await call('cat /etc/shadow')).ok).toBe(false);
    expect(commands).toHaveLength(1);
  });

  it('asks once for a change allowed for the task and audits the rest as granted', async () => {
    const requestApproval = vi.fn(async () => ({ approved: true, source: 'user' as const, forTask: true }));
    const { executor, context, audits, commands } = await setup('build', undefined, { requestApproval });
    const run = (command: string) =>
      executor.runCommand({ scope: 'remote', hosts: ['web-01'], command }, context);
    await run('systemctl restart nginx');
    await run('nginx -t && systemctl reload nginx.service');
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(audits.at(-1)).toMatchObject({ approvalSource: 'auto', policyRule: 'grant.task', decision: 'allow' });
    await run('systemctl restart nginx; rm -rf /srv/app');
    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(commands).toHaveLength(3);
  });

  it('runs the commands of an approved plan once and audits them as planned', async () => {
    const requestApproval = vi.fn(async (_request: ApprovalRequest) => ({
      approved: true,
      source: 'user' as const,
      forTask: true,
    }));
    const { executor, context, audits } = await setup('build', undefined, { requestApproval });
    const hosts = ['web-01'];
    const proposed = await executor.proposePlan(
      {
        plan: '1. Apply the change.',
        commands: [
          { command: 'frobnicate --apply', hosts },
          { command: 'systemctl restart nginx', hosts, sudo: true },
          { command: 'rm -rf /srv/app', hosts },
        ],
      },
      context,
    );
    expect(proposed.summary).toContain('without asking: 1, 2.');
    expect(proposed.summary).toContain('Not covered by this approval: 3.');
    expect((proposed.data as { plan: { text: string } }).plan.text).toContain('frobnicate --apply [web-01]');
    expect(requestApproval).toHaveBeenCalledTimes(1);

    await executor.runCommand({ scope: 'remote', hosts, command: 'frobnicate --apply' }, context);
    expect(audits.at(-1)).toMatchObject({ approvalSource: 'auto', policyRule: 'plan.approved' });
    await executor.runCommand({ scope: 'remote', hosts, command: 'systemctl restart nginx', sudo: true }, context);
    expect(audits.at(-1)).toMatchObject({ approvalSource: 'auto', policyRule: 'plan.approved' });
    expect(requestApproval).toHaveBeenCalledTimes(1);
    await executor.runCommand({ scope: 'remote', hosts, command: 'rm -rf /srv/app' }, context);
    expect(requestApproval).toHaveBeenCalledTimes(2);
  });

  it('refuses a plan that names a host outside the target set', async () => {
    const requestApproval = vi.fn();
    const { executor, context } = await setup('build', undefined, { requestApproval });
    const result = await executor.proposePlan(
      { plan: '1. x', commands: [{ command: 'id', hosts: ['db-99'] }] },
      context,
    );
    expect(result.ok).toBe(false);
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('starts a remote command in the background and lists it', async () => {
    const { executor, context } = await setup();
    const result = await executor.runCommand(
      { scope: 'remote', hosts: ['web-01'], command: 'sleep 1', background: true },
      context,
    );
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('background');
    expect(result.results[0]?.runId).toMatch(/^run_/);
    expect(result.results[0]?.background).toBe(true);

    const jobs = executor.listJobs({ all: true }, context);
    expect(jobs.ok).toBe(true);
    expect(jobs.results[0]?.stdout).toContain(result.results[0]!.runId!);
  });

  it('routes remote list, delete, move, and mkdir through SFTP', async () => {
    const { executor, context, sessions } = await setup();

    const listed = await executor.listFiles(
      { scope: 'remote', hosts: ['web-01'], path: '/tmp' },
      context,
    );
    expect(listed.tool).toBe('list_files');
    expect(listed.ok).toBe(true);
    expect(listed.results[0]?.stdout).toContain('a.txt');
    expect(sessions.listDirectory).toHaveBeenCalledWith('web-01', '/tmp', 5_000);

    const deleted = await executor.deleteFile(
      { scope: 'remote', hosts: ['web-01'], path: '/tmp/a b', recursive: true },
      context,
    );
    expect(deleted.tool).toBe('delete_file');
    expect(deleted.ok).toBe(true);
    expect(sessions.deletePath).toHaveBeenCalledWith('web-01', '/tmp/a b', true, 5_000);

    const made = await executor.mkdir(
      { scope: 'remote', hosts: ['web-01'], path: '/tmp/new dir' },
      context,
    );
    expect(made.tool).toBe('mkdir');
    expect(made.ok).toBe(true);
    expect(sessions.makeDirectory).toHaveBeenCalledWith('web-01', '/tmp/new dir', true, 5_000);

    const moved = await executor.moveFile(
      { scope: 'remote', hosts: ['web-01'], from: '/tmp/a b', to: '/tmp/c d' },
      context,
    );
    expect(moved.tool).toBe('move_file');
    expect(moved.ok).toBe(true);
    expect(sessions.movePath).toHaveBeenCalledWith('web-01', '/tmp/a b', '/tmp/c d', 5_000);
  });

  it('lists the local workspace with the unified tool', async () => {
    const { executor, context } = await setup();
    const listed = await executor.listFiles({ scope: 'local' }, context);
    expect(listed.tool).toBe('list_files');
    expect(listed.ok).toBe(true);
    expect(listed.results[0]?.stdout).toContain('a.txt');
  });
});
