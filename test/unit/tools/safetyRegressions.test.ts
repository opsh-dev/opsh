import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextTurnFromTask } from '../../../src/agent/context.js';
import { HeadlessApprover } from '../../../src/agent/headless.js';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import type { ApprovalRequest, AuditEntry, ExecResult, TaskRecord } from '../../../src/core/types.js';
import { Workspace } from '../../../src/core/workspace.js';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { RiskClassifier } from '../../../src/safety/risk.js';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

/** Run a generated command in a real shell, as the remote side would. */
function shell(command: string, cwd: string): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', command], { cwd }, (error, stdout, stderr) => {
      resolve({
        exitCode: error ? Number(error.code ?? 1) : 0,
        stdout,
        stderr,
        durationMs: 1,
        timedOut: false,
        remoteKilled: false,
      });
    });
  });
}

async function setup(profile: 'plan' | 'build', allowDestructive = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-safety-'));
  dirs.push(root);
  const headless = new HeadlessApprover({ allowModifying: true, allowDestructive, allowPlan: true });
  const requests: ApprovalRequest[] = [];
  const audits: AuditEntry[] = [];
  const redactor = new Redactor();
  const sessions = {
    status: () => 'connected' as const,
    exec: vi.fn((_host: string, command: string) => shell(command, root)),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    writeFileAtomic: vi.fn(),
    listDirectory: vi.fn(),
    deletePath: vi.fn(async () => undefined),
    movePath: vi.fn(async () => undefined),
    makeDirectory: vi.fn(async () => undefined),
  };
  const executor = new ToolExecutor({
    sessions,
    classifier: new RiskClassifier(DEFAULT_RISK_RULES),
    approvals: new ApprovalManager({
      config: { profile },
      redactor,
      approver: {
        requestApproval: (request) => {
          requests.push(request);
          return headless.requestApproval(request);
        },
      },
    }),
    audit: { append: async (entry: AuditEntry) => void audits.push(entry) } as never,
    redactor,
    sudo: new InMemorySudo(async () => ''),
    config: {
      concurrency: 1,
      maxOutputBytes: 1_000_000,
      maxCaptureBytes: 1_000_000,
      commandTimeoutMs: 5_000,
      failFast: false,
    },
    targets: targetRuntime([host('web-01')]),
  });
  const context: ToolContext = {
    taskId: 'task-safety',
    prompt: 'safety',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    targetSet: new Set(['web-01']),
    signal: new AbortController().signal,
    workspace: new Workspace(root),
  };
  const write = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  };
  return { root, executor, context, sessions, requests, audits, write };
}

const remote = { scope: 'remote', hosts: ['web-01'] };

describe.skipIf(process.platform !== 'linux')('native remote search', () => {
  it('passes the grep include filter as data and audits it', async () => {
    const { root, executor, context, audits, write } = await setup('plan');
    await write('a.ts', 'needle\n');
    await write('b.txt', 'needle\n');

    const include = "*.ts; touch 'pwned' #";
    await executor.grep({ ...remote, pattern: 'needle', path: root, include }, context);
    expect((await fs.readdir(root)).sort()).toEqual(['a.ts', 'b.txt']);
    expect(audits.at(-1)?.command).toContain(`include=${include}`);

    const found = await executor.grep({ ...remote, pattern: 'needle', path: root, include: '*.ts' }, context);
    expect(found.results[0]?.stdout).toBe('Found 1 matches in 1 files\na.ts:\n  Line 1: needle');
  });

  it('treats a search path that starts with a dash as a path', async () => {
    const { root, executor, context, write } = await setup('plan');
    await write('keep.txt', 'needle\n');
    await write('-delete/inner.txt', 'needle\n');

    const globbed = await executor.glob({ ...remote, pattern: '*.txt', path: '-delete' }, context);
    expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('needle\n');
    expect(globbed.results[0]?.stdout).toBe('inner.txt');

    const grepped = await executor.grep({ ...remote, pattern: 'needle', path: '-delete' }, context);
    expect(grepped.results[0]?.stdout).toBe('Found 1 matches in 1 files\ninner.txt:\n  Line 1: needle');
  });

  it('never returns content from files classified as sensitive', async () => {
    const { root, executor, context, write } = await setup('plan');
    const sensitive = [
      'ssh/.ssh/id_ed25519',
      'app/credentials.json',
      'app/secret.yaml',
      'app/token.txt',
      'app/.env.production',
      // Only the path classifier matches these; the grep prefilter is case-sensitive.
      'app/SERVER.PEM',
      'app/Credentials',
    ];
    for (const file of sensitive) await write(file, 'needle\n');
    await write('app/main.conf', 'needle: with: colons\n');

    const result = await executor.grep({ ...remote, pattern: 'needle', path: root }, context);
    expect(result.results[0]?.stdout).toBe(
      'Found 1 matches in 1 files\napp/main.conf:\n  Line 1: needle: with: colons\n(2 sensitive file(s) skipped.)',
    );

    const direct = await executor.grep(
      { ...remote, pattern: 'needle', path: path.join(root, 'app/SERVER.PEM') },
      context,
    );
    expect(direct.results[0]?.stdout).not.toContain('needle');
  });
});

describe('critical paths in remote file operations', () => {
  it.each([
    ['move onto', 'moveFile', { from: '/tmp/x', to: '/etc/sudoers' }, 'movePath'],
    ['move away', 'moveFile', { from: '/etc/sudoers', to: '/tmp/x' }, 'movePath'],
    ['mkdir', 'mkdir', { path: '/etc/cron.d/new' }, 'makeDirectory'],
  ] as const)('requires destructive approval to %s a critical path', async (_name, tool, input, operation) => {
    const refused = await setup('build');
    const result = await refused.executor[tool]({ ...remote, ...input }, refused.context);
    expect(result.ok).toBe(false);
    expect(refused.sessions[operation]).not.toHaveBeenCalled();
    expect(refused.requests[0]).toMatchObject({
      risk: 'destructive',
      capabilities: ['write', 'fs.write.critical'],
    });

    const allowed = await setup('build', true);
    expect((await allowed.executor[tool]({ ...remote, ...input }, allowed.context)).ok).toBe(true);
    expect(allowed.sessions[operation]).toHaveBeenCalledOnce();
  });

  it('keeps ordinary moves modifying and marks critical deletes', async () => {
    const { executor, context, requests } = await setup('build');
    expect((await executor.moveFile({ ...remote, from: '/tmp/a', to: '/tmp/b' }, context)).ok).toBe(true);
    expect(requests[0]?.risk).toBe('modifying');

    expect((await executor.deleteFile({ ...remote, path: '/etc/hosts' }, context)).ok).toBe(false);
    expect(requests[1]?.capabilities).toEqual(['delete', 'fs.write.critical']);
  });
});

describe.skipIf(process.platform !== 'linux')('native grep support', () => {
  it('falls back to SFTP when the target grep rejects an option', async () => {
    const { executor, context, sessions } = await setup('plan');
    // BusyBox grep rejects -Z and -P with status 2, which a pipe into head hides.
    sessions.exec.mockImplementation((_host: string, command: string) =>
      shell(`grep() { return 2; }; ${command}`, '/'),
    );
    sessions.listDirectory.mockResolvedValue([
      { name: 'a.txt', longname: '', size: 7, isDirectory: false, isSymbolicLink: false },
    ]);
    sessions.readFile.mockResolvedValue({ content: 'needle\n', truncated: false, size: 7 });
    const found = await executor.grep({ ...remote, pattern: 'needle', path: '/srv' }, context);
    expect(found.results[0]?.stdout).toContain('a.txt:\n  Line 1: needle');
  });
});

describe('transfers', () => {
  it('audits an upload rejected by target containment', async () => {
    const { executor, context, audits, sessions } = await setup('build', true);
    const result = await executor.uploadFile(
      { hosts: ['db-01'], local_path: 'a', remote_path: '/tmp/a' },
      context,
    );
    expect(result.ok).toBe(false);
    expect(sessions.writeFileAtomic).not.toHaveBeenCalled();
    expect(audits).toEqual([
      expect.objectContaining({
        host: 'db-01',
        action: 'upload',
        scope: 'transfer',
        decision: 'deny',
        rule: 'target.containment',
      }),
    ]);
  });
});

describe('redaction', () => {
  it('redacts local reads by line', async () => {
    const { executor, context, write } = await setup('build');
    await write('notes.txt', 'first\npassword=hunter2hunter2\n');
    const result = await executor.readFile({ scope: 'local', path: 'notes.txt', line_offset: 1 }, context);
    expect(result.results[0]?.stdout).toContain('first');
    expect(result.results[0]?.stdout).toContain('[REDACTED]');
    expect(result.results[0]?.stdout).not.toContain('hunter2');
  });

  it('redacts per-host results before a turn is saved to a session', () => {
    const secret = 'password=hunter2hunter2';
    const task: TaskRecord = {
      id: 'task-1',
      prompt: 'read',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      startedAt: '2026-01-01T00:00:00.000Z',
      commandResults: [],
      toolCalls: [
        {
          id: 'call-1',
          name: 'read_file',
          input: { path: 'notes.txt' },
          result: {
            tool: 'read_file',
            ok: true,
            summary: 'Read',
            results: [
              { host: 'web-01', status: 'ok', exitCode: 0, durationMs: 1, stdout: secret, stderr: secret, error: secret, diff: secret },
            ],
          },
        },
      ],
      iterations: 1,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      status: 'completed',
    };
    const turn = contextTurnFromTask(task, new Redactor());
    expect(turn.actions[0]?.results?.[0]?.stdout).toBe('[REDACTED]');
    expect(JSON.stringify(turn)).not.toContain('hunter2');
  });
});
