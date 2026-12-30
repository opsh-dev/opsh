import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalRequest, AuditEntry } from '../../src/core/types.js';
import { Workspace } from '../../src/core/workspace.js';
import { ApprovalManager } from '../../src/safety/approval.js';
import { Redactor } from '../../src/safety/redaction.js';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { ToolExecutor, type ToolContext, type ToolResult } from '../../src/tools/executor.js';
import { targetRuntime } from '../support/targets.js';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');

describe.skipIf(!sshdAvailable)('directory transfers', () => {
  let sshd: LocalSshd;
  let manager: ConnectionManager;
  let base: string;
  let local: string;
  let remote: string;
  let requests: ApprovalRequest[];
  let audits: AuditEntry[];
  let onApproval: () => Promise<boolean>;
  let abort: AbortController;

  beforeAll(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-tree-'));
    sshd = await LocalSshd.create();
    manager = new ConnectionManager({
      hosts: ['a', 'b'].map((name) => sshd.hostConfig(name, { platform: 'linux' })),
      app: testAppConfig(),
      ssh: testSshConfig(sshd.knownHostsFile),
      prompts: noPrompts,
    });
    await Promise.all(['a', 'b'].map((name) => manager.connect(name)));
  });
  afterAll(async () => {
    await manager?.shutdown();
    await sshd?.stop();
    await fs.rm(base, { recursive: true, force: true });
  });
  beforeEach(async () => {
    local = await fs.mkdtemp(path.join(base, 'local-'));
    remote = await fs.mkdtemp(path.join(base, 'remote-'));
    requests = [];
    audits = [];
    onApproval = async () => true;
    abort = new AbortController();
  });

  const run = (tool: 'uploadFile' | 'downloadFile', input: Record<string, unknown>, hosts = ['a']): Promise<ToolResult> => {
    const redactor = new Redactor();
    const executor = new ToolExecutor({
      sessions: manager,
      classifier: {} as never,
      approvals: new ApprovalManager({
        config: { profile: 'build' },
        redactor,
        approver: {
          requestApproval: async (request) => {
            requests.push(request);
            return { approved: await onApproval(), source: 'user' };
          },
        },
      }),
      audit: { append: async (entry: AuditEntry) => void audits.push(entry) } as never,
      redactor,
      sudo: {} as never,
      config: { concurrency: 2, maxOutputBytes: 1 << 20, commandTimeoutMs: 5_000, failFast: false },
      targets: targetRuntime(manager.hosts),
    });
    const context: ToolContext = {
      taskId: 'task-tree',
      prompt: 'tree',
      targetExpression: 'manual',
      targetHosts: ['a', 'b'],
      targetSet: new Set(['a', 'b']),
      signal: abort.signal,
      workspace: new Workspace(local),
    };
    return executor[tool]({ hosts, local_path: 'site', remote_path: `${remote}/www`, ...input }, context);
  };
  const put = async (root: string, files: Record<string, string>): Promise<void> => {
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), content);
    }
  };
  const read = async (root: string): Promise<Record<string, string>> => {
    const names = (await fs.readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    const entries = await Promise.all(
      names.map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(root, file), await fs.readFile(file, 'utf8')] as const;
      }),
    );
    return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
  };
  const failure = (result: ToolResult): string => {
    expect(result.ok).toBe(false);
    return [result.summary, ...result.results.map((entry) => entry.error ?? entry.skippedReason ?? '')].join('\n');
  };

  it('copies 200 files each way and shows every one of them', async () => {
    const tree = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`d${i % 7}/e/f${i}`, `content ${i}`]));
    await put(path.join(local, 'site'), tree);
    await fs.mkdir(path.join(local, 'site/empty'));
    const up = await run('uploadFile', {});
    expect(up.ok).toBe(true);
    expect(await read(`${remote}/www`)).toEqual(await read(path.join(local, 'site')));
    expect((await fs.stat(`${remote}/www/empty`)).isDirectory()).toBe(true);
    expect(requests).toHaveLength(1);
    for (const name of Object.keys(tree)) expect(requests[0]!.detail).toContain(`new: ${name} (`);
    expect(requests[0]!.detail).toContain('Files: 200 in 16 directories');
    expect(audits).toMatchObject([{ host: 'a', decision: 'allow', exitCode: 0, command: expect.stringContaining('200 files') }]);

    const down = await run('downloadFile', { local_path: 'deep/copy' });
    expect(down.ok).toBe(true);
    expect(await read(path.join(local, 'deep/copy'))).toEqual(await read(path.join(local, 'site')));
  });

  it('merges into an existing directory, names what it replaces, and keeps backups', async () => {
    await put(path.join(local, 'site'), { 'a.txt': 'new', 'b.txt': 'b', '.env': 'KEY=1' });
    await put(`${remote}/www`, { 'a.txt': 'old', 'other.txt': 'stays' });
    const up = await run('uploadFile', {});
    expect(up.results[0]?.stdout).toContain('replaced 1');
    expect(await read(`${remote}/www`)).toEqual({
      '.env': 'KEY=1', 'a.txt': 'new', 'a.txt.opsh.bak': 'old', 'b.txt': 'b', 'other.txt': 'stays',
    });
    const { detail } = requests[0]!;
    expect(detail).toContain('Replaces: 1 existing files, kept as .opsh.bak');
    expect(detail).toContain('Sensitive files: .env');
    expect(detail.split('\n\n')[1]!.split('\n')).toEqual(['replace: a.txt (3 B)', 'new: .env (5 B)', 'new: b.txt (1 B)']);

    // The backup made above does not collide with the next one.
    await put(path.join(local, 'site'), { 'a.txt': 'local' });
    expect((await run('downloadFile', {})).ok).toBe(true);
    expect(await read(path.join(local, 'site'))).toMatchObject({ 'a.txt': 'new', 'a.txt.opsh.bak': 'local' });
  });

  it('asks once for several hosts and treats a system path inside the tree as critical', async () => {
    await put(path.join(local, 'site'), { 'etc/passwd': 'x' });
    onApproval = async () => false;
    failure(await run('uploadFile', { remote_path: '/' }, ['a', 'b']));
    expect(requests).toMatchObject([{ risk: 'destructive', hosts: ['a', 'b'] }]);
    expect(audits).toMatchObject([{ host: 'a', decision: 'deny' }, { host: 'b', decision: 'deny' }]);
  });

  it('refuses links and files in the way before asking', async () => {
    await put(path.join(local, 'site'), { 'sub/a': 'x' });
    const outside = await fs.mkdtemp(path.join(base, 'outside-'));
    await fs.mkdir(`${remote}/www`);
    await fs.symlink(outside, `${remote}/www/sub`);
    expect(failure(await run('uploadFile', {}))).toContain('www/sub is a symbolic link, not a directory');
    await put(remote, { plain: '' });
    expect(failure(await run('uploadFile', { remote_path: `${remote}/plain` }))).toContain('is a file, not a directory');
    expect(requests).toHaveLength(0);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('does not write through a link of the workspace', async () => {
    await put(`${remote}/www`, { 'sub/a': 'x' });
    const outside = await fs.mkdtemp(path.join(base, 'outside-'));
    await fs.mkdir(path.join(local, 'site'));
    await fs.symlink(outside, path.join(local, 'site/sub'));
    failure(await run('downloadFile', {}));
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('stops when something changed during the approval, and says how far it got', async () => {
    await put(path.join(local, 'site'), { a: 'a', b: 'b' });
    onApproval = async () => {
      await put(`${remote}/www`, { b: 'someone else' });
      return true;
    };
    // The directory itself appeared meanwhile.
    failure(await run('uploadFile', {}));
    expect(await read(`${remote}/www`)).toEqual({ b: 'someone else' });

    await fs.rm(`${remote}/www/b`);
    expect(failure(await run('uploadFile', {}))).toMatch(/Copied \d of 2 files, then stopped. b: .*created during approval/);
    expect(await fs.readFile(`${remote}/www/b`, 'utf8')).toBe('someone else');
    expect(audits.at(-1)).toMatchObject({ decision: 'allow', exitCode: 1 });
  });

  it('stops on cancel and leaves no partial files', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024);
    await put(path.join(local, 'site'), Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, big])));
    onApproval = async () => {
      // Cancel in the middle of the copy, however fast the machine is.
      const cancelOnceCopying = async (): Promise<void> => {
        while ((await fs.readdir(`${remote}/www`).catch(() => [])).length === 0) await sleep(1);
        abort.abort();
      };
      void cancelOnceCopying();
      return true;
    };
    expect(failure(await run('uploadFile', {}))).toContain('cancelled');
    const copied = await read(`${remote}/www`);
    expect(Object.keys(copied).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(Object.values(copied).every((content) => content === big)).toBe(true);
  });
});
