import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../src/config/defaults.js';
import type { ApprovalRequest, AuditEntry } from '../../src/core/types.js';
import { Workspace } from '../../src/core/workspace.js';
import { ApprovalManager } from '../../src/safety/approval.js';
import { Redactor } from '../../src/safety/redaction.js';
import { RiskClassifier } from '../../src/safety/risk.js';
import { InMemorySudo } from '../../src/safety/sudo.js';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { ToolExecutor, type ToolContext, type ToolResult } from '../../src/tools/executor.js';
import { targetRuntime } from '../support/targets.js';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

/**
 * One contract for the file tools, run against the local workspace, against a
 * real SSH host with native grep/find, and against the same host through the
 * SFTP walker that other platforms use. A case that passes on one backend and
 * fails on another is a bug in the tools, not something to special-case here.
 */

const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');
const LIMIT = 1024 * 1024;

type FileTool =
  | 'readFile'
  | 'writeFile'
  | 'editFile'
  | 'multiEdit'
  | 'listFiles'
  | 'glob'
  | 'grep'
  | 'deleteFile'
  | 'moveFile'
  | 'mkdir';

const backends = [
  { name: 'local workspace', host: undefined },
  { name: 'SSH with native search', host: 'linux' },
  { name: 'SSH with the SFTP walker', host: 'freebsd' },
] as const;

let sshd: LocalSshd | undefined;
let manager: ConnectionManager | undefined;

beforeAll(async () => {
  if (!sshdAvailable) return;
  sshd = await LocalSshd.create();
  manager = new ConnectionManager({
    hosts: [
      sshd.hostConfig('linux', { platform: 'linux' }),
      sshd.hostConfig('freebsd', { platform: 'freebsd' }),
    ],
    app: testAppConfig(),
    ssh: testSshConfig(sshd.knownHostsFile),
    prompts: noPrompts,
  });
  await Promise.all([manager.connect('linux'), manager.connect('freebsd')]);
});

afterAll(async () => {
  await manager?.shutdown();
  await sshd?.stop();
});

describe.each(backends)('file tools on $name', ({ host }) => {
  if (host && !sshdAvailable) {
    it.skip('needs sshd', () => undefined);
    return;
  }

  let root: string;
  let approve: boolean;
  let requests: ApprovalRequest[];
  let audits: AuditEntry[];

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-files-')));
    approve = true;
    requests = [];
    audits = [];
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const PATH_KEYS = ['path', 'from', 'to'];

  async function call(
    tool: FileTool,
    input: Record<string, unknown>,
    profile: 'plan' | 'build' = 'build',
    workspace = new Workspace(root),
  ): Promise<ToolResult> {
    const redactor = new Redactor();
    const executor = new ToolExecutor({
      sessions: manager ?? ({ status: () => 'idle' } as never),
      classifier: new RiskClassifier(DEFAULT_RISK_RULES),
      approvals: new ApprovalManager({
        config: { profile },
        redactor,
        approver: {
          requestApproval: async (request) => {
            requests.push(request);
            return { approved: approve, source: 'user' };
          },
        },
      }),
      audit: { append: async (entry: AuditEntry) => void audits.push(entry) } as never,
      redactor,
      sudo: new InMemorySudo(async () => ''),
      config: {
        concurrency: 2,
        maxOutputBytes: LIMIT,
        commandTimeoutMs: 5_000,
        failFast: false,
      },
      targets: targetRuntime(sshd ? [
        sshd.hostConfig('linux', { platform: 'linux' }),
        sshd.hostConfig('freebsd', { platform: 'freebsd' }),
      ] : []),
    });
    const targets = host ? [host] : [];
    const context: ToolContext = {
      taskId: 'task-contract',
      prompt: 'contract',
      targetExpression: 'manual',
      targetHosts: targets,
      targetSet: new Set(targets),
      signal: new AbortController().signal,
      workspace,
    };
    const located = Object.fromEntries(
      Object.entries(input).map(([key, value]) =>
        host && PATH_KEYS.includes(key) ? [key, path.posix.join(root, value as string)] : [key, value],
      ),
    );
    return executor[tool](
      host ? { scope: 'remote', hosts: [host], ...located } : { scope: 'local', ...located },
      context,
    );
  }

  const put = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  };
  const get = (file: string): Promise<string> => fs.readFile(path.join(root, file), 'utf8');
  const exists = (file: string): boolean => existsSync(path.join(root, file));
  /** Everything the model can learn about why a call failed. */
  const failure = (result: ToolResult): string => {
    expect(result.ok).toBe(false);
    return [result.summary, ...result.results.map((entry) => entry.error ?? entry.skippedReason ?? '')].join('\n');
  };
  const output = (result: ToolResult): string => {
    expect(result).toMatchObject({ ok: true });
    return result.results[0]!.stdout;
  };

  describe('write_file', () => {
    it('creates a file with the requested mode', async () => {
      expect((await call('writeFile', { path: 'run.sh', content: 'echo hi\n', mode: 0o750 })).ok).toBe(true);
      expect(await get('run.sh')).toBe('echo hi\n');
      expect((await fs.stat(path.join(root, 'run.sh'))).mode & 0o777).toBe(0o750);
    });

    it('keeps the mode and a backup when it replaces a file', async () => {
      await put('a.conf', 'old\n');
      await fs.chmod(path.join(root, 'a.conf'), 0o600);
      expect((await call('writeFile', { path: 'a.conf', content: 'new\n' })).ok).toBe(true);
      expect(await get('a.conf')).toBe('new\n');
      expect(await get('a.conf.opsh.bak')).toBe('old\n');
      expect((await fs.stat(path.join(root, 'a.conf'))).mode & 0o777).toBe(0o600);
      expect(requests[0]?.diff).toContain('-old\n+new');
    });

    it('refuses an invalid mode, oversized content, and a symbolic link', async () => {
      expect(failure(await call('writeFile', { path: 'a', content: 'x', mode: 0o4755 }))).toContain('0777');
      expect(failure(await call('writeFile', { path: 'a', content: 'x'.repeat(LIMIT + 1) }))).toContain('1 MiB');
      expect(requests).toHaveLength(0);
      await put('real', 'real\n');
      await fs.symlink('real', path.join(root, 'link'));
      expect(failure(await call('writeFile', { path: 'link', content: 'x' }))).toMatch(/symbolic link/i);
      expect(await get('real')).toBe('real\n');
    });
  });

  describe('edit_file', () => {
    it('replaces one exact match, or every match with replace_all', async () => {
      await put('a.txt', 'one two one\n');
      expect(failure(await call('editFile', { path: 'a.txt', old_text: 'one', new_text: '1' }))).toContain('found 2 matches');
      expect(failure(await call('editFile', { path: 'a.txt', old_text: 'six', new_text: '6' }))).toContain('old_text was not found');
      expect(requests).toHaveLength(0);
      expect((await call('editFile', { path: 'a.txt', old_text: 'two', new_text: '$&' })).ok).toBe(true);
      expect(await get('a.txt')).toBe('one $& one\n');
      expect((await call('editFile', { path: 'a.txt', old_text: 'one', new_text: '1', replace_all: true })).ok).toBe(true);
      expect(await get('a.txt')).toBe('1 $& 1\n');
    });

    it('refuses a missing file and a result over the write limit', async () => {
      expect(failure(await call('editFile', { path: 'none', old_text: 'a', new_text: 'b' }))).toContain('does not exist');
      await put('a.txt', 'a');
      expect(
        failure(await call('editFile', { path: 'a.txt', old_text: 'a', new_text: 'b'.repeat(LIMIT + 1) })),
      ).toContain('1 MiB');
      expect(requests).toHaveLength(0);
      expect(await get('a.txt')).toBe('a');
    });
  });

  describe('multi_edit', () => {
    it('applies ordered edits under one approval', async () => {
      await put('a.txt', 'a=1\nb=2\n');
      const edits = [
        { old_text: 'a=1', new_text: 'a=3' },
        { old_text: 'a=3\nb=2', new_text: 'done' },
      ];
      expect((await call('multiEdit', { path: 'a.txt', edits })).ok).toBe(true);
      expect(await get('a.txt')).toBe('done\n');
      expect(requests).toHaveLength(1);
    });

    it('writes nothing when one edit fails, changes nothing, or makes the file too large', async () => {
      await put('a.txt', 'a=1\n');
      const good = { old_text: 'a=1', new_text: 'a=2' };
      expect(failure(await call('multiEdit', { path: 'a.txt', edits: [good, { old_text: 'zz', new_text: '' }] }))).toContain('edit 2');
      expect(failure(await call('multiEdit', { path: 'a.txt', edits: [{ old_text: 'a', new_text: 'a' }] }))).toContain('no changes');
      expect(
        failure(await call('multiEdit', { path: 'a.txt', edits: [{ old_text: 'a', new_text: 'b'.repeat(LIMIT + 1) }] })),
      ).toContain('1 MiB');
      expect(requests).toHaveLength(0);
      expect(await get('a.txt')).toBe('a=1\n');
    });
  });

  describe('read_file', () => {
    it('reads by byte and by line, and redacts both', async () => {
      await put('a.txt', 'first\npassword=hunter2hunter2\nthird\n');
      const whole = output(await call('readFile', { path: 'a.txt' }));
      expect(whole).toContain('[REDACTED]');
      expect(whole).not.toContain('hunter2');
      expect(output(await call('readFile', { path: 'a.txt', offset: 2, max_bytes: 3 }))).toBe('rst');
      const line = output(await call('readFile', { path: 'a.txt', line_offset: 2, line_limit: 1 }));
      expect(line).toBe('2: [REDACTED]');
    });

    it('refuses mixed ranges and reports a missing file', async () => {
      await put('a.txt', 'x');
      expect(failure(await call('readFile', { path: 'a.txt', offset: 1, line_offset: 1 }))).toContain('not both');
      expect(failure(await call('readFile', { path: 'none' }))).toMatch(/no such file/i);
    });

    it('asks before it reads a sensitive file', async () => {
      await put('.ssh/id_ed25519', 'key body\n');
      approve = false;
      await call('readFile', { path: '.ssh/id_ed25519' }).then(failure);
      expect(requests[0]?.capabilities).toContain('fs.read.sensitive');
      approve = true;
      expect(output(await call('readFile', { path: '.ssh/id_ed25519' }))).toContain('key body');
    });
  });

  describe('search', () => {
    beforeEach(async () => {
      await put('src/app.ts', 'const port = 80;\nconst Host = "a";\n');
      await put('src/deep/b.ts', 'port: 443\n');
      await put('readme.md', 'open a/b/ here\n');
      await put('node_modules/x.ts', 'port\n');
    });

    it('finds paths by name and by glob', async () => {
      const sorted = (result: ToolResult): string[] => output(result).split('\n').sort();
      expect(sorted(await call('glob', { path: '.', pattern: '*.ts' }))).toEqual(['src/app.ts', 'src/deep/b.ts']);
      expect(sorted(await call('glob', { path: 'src', pattern: '**/*.ts' }))).toEqual(['app.ts', 'deep/b.ts']);
      expect(output(await call('glob', { path: '.', pattern: '*.rs' }))).toBe('No files found');
    });

    it('reports matches grouped by relative path', async () => {
      const found = output(await call('grep', { path: 'src', pattern: 'port' }));
      expect(found).toContain('Found 2 matches in 2 files');
      expect(found).toContain('app.ts:\n  Line 1: const port = 80;');
      expect(found).toContain('deep/b.ts:\n  Line 1: port: 443');
      expect(output(await call('grep', { path: '.', pattern: 'absent' }))).toBe('No matches found');
    });

    it('uses the same regular expressions everywhere', async () => {
      expect(output(await call('grep', { path: '.', pattern: '= \\d+|: \\d{3}$' }))).toContain('Found 2 matches');
      expect(output(await call('grep', { path: '.', pattern: 'a/b/' }))).toContain('readme.md:');
      expect(output(await call('grep', { path: '.', pattern: 'd+|' , literal: true }))).toBe('No matches found');
      expect(output(await call('grep', { path: '.', pattern: 'host' }))).toBe('No matches found');
      expect(output(await call('grep', { path: '.', pattern: 'host', caseSensitive: false }))).toContain('Line 2:');
      expect(failure(await call('grep', { path: '.', pattern: '(' }))).toMatch(/regular expression/i);
    });

    it('filters by include', async () => {
      const found = output(await call('grep', { path: '.', pattern: 'port|open', include: '*.md' }));
      expect(found).toContain('Found 1 matches');
      const nested = output(await call('grep', { path: '.', pattern: 'port', include: 'src/**/*.ts' }));
      expect(nested).toContain('Found 2 matches');
    });

    it('skips sensitive files, shortens long lines, and reports a cut result', async () => {
      await put('credentials.json', 'port\n');
      await put('SERVER.PEM', 'port\n');
      const found = output(await call('grep', { path: '.', pattern: 'port' }));
      expect(found).not.toMatch(/credentials|PEM/);
      expect(found).toMatch(/sensitive file\(s\) skipped/);
      await put('long.txt', `needle${'x'.repeat(5_000)}\nneedle\n`);
      const long = output(await call('grep', { path: '.', pattern: 'needle', limit: 1 }));
      expect(long.length).toBeLessThan(600);
      expect(long).toContain('truncated');
    });
  });

  it('finds a file created moments after an earlier search', async () => {
    const workspace = new Workspace(root);
    expect(output(await call('glob', { path: '.', pattern: '*.new' }, 'build', workspace))).toBe('No files found');
    await put('a.new', 'x');
    expect(output(await call('glob', { path: '.', pattern: '*.new' }, 'build', workspace))).toBe('a.new');
  });

  it('lists a directory', async () => {
    await put('dir/a.txt', 'x');
    await put('dir/sub/b.txt', 'x');
    const listed = output(await call('listFiles', { path: 'dir' }));
    expect(listed).toContain('a.txt');
    expect(listed).toMatch(/^d.*sub$/m);
    expect(requests).toHaveLength(0);
  });

  describe('delete_file', () => {
    it('deletes a file, and a directory only when recursive', async () => {
      await put('a.txt', 'x');
      await put('dir/b.txt', 'x');
      expect((await call('deleteFile', { path: 'a.txt' })).ok).toBe(true);
      expect(exists('a.txt')).toBe(false);
      failure(await call('deleteFile', { path: 'dir' }));
      expect(exists('dir/b.txt')).toBe(true);
      expect((await call('deleteFile', { path: 'dir', recursive: true })).ok).toBe(true);
      expect(exists('dir')).toBe(false);
      expect(requests.every((request) => request.risk === 'destructive')).toBe(true);
    });
  });

  describe('move_file', () => {
    it('moves files and directories', async () => {
      await put('dir/a.txt', 'x');
      expect((await call('moveFile', { from: 'dir/a.txt', to: 'b.txt' })).ok).toBe(true);
      expect((await call('moveFile', { from: 'dir', to: 'moved' })).ok).toBe(true);
      expect(await get('b.txt')).toBe('x');
      expect(exists('moved')).toBe(true);
      failure(await call('moveFile', { from: 'none', to: 'x' }));
    });

    it('never replaces an existing destination', async () => {
      await put('a.txt', 'a');
      await put('b.txt', 'b');
      await fs.mkdir(path.join(root, 'dir'));
      await fs.mkdir(path.join(root, 'empty'));
      expect(failure(await call('moveFile', { from: 'a.txt', to: 'b.txt' }))).toContain('destination already exists');
      expect(failure(await call('moveFile', { from: 'dir', to: 'empty' }))).toContain('destination already exists');
      expect(await get('a.txt')).toBe('a');
      expect(await get('b.txt')).toBe('b');
      expect(exists('dir') && exists('empty')).toBe(true);
    });
  });

  it('creates directories with parents unless recursive is false', async () => {
    expect((await call('mkdir', { path: 'a/b/c' })).ok).toBe(true);
    expect((await call('mkdir', { path: 'a/b/c' })).ok).toBe(true);
    expect(exists('a/b/c')).toBe(true);
    failure(await call('mkdir', { path: 'x/y', recursive: false }));
    await put('file', 'x');
    failure(await call('mkdir', { path: 'file' }));
  });

  describe('approvals', () => {
    const mutations: Array<[FileTool, Record<string, unknown>, string]> = [
      ['writeFile', { path: 'a.txt', content: 'new' }, 'write'],
      ['editFile', { path: 'a.txt', old_text: 'old', new_text: 'new' }, 'write'],
      ['multiEdit', { path: 'a.txt', edits: [{ old_text: 'old', new_text: 'new' }] }, 'write'],
      ['deleteFile', { path: 'a.txt' }, 'delete'],
      ['moveFile', { from: 'a.txt', to: 'b.txt' }, 'move'],
      ['mkdir', { path: 'dir' }, 'mkdir'],
    ];

    it.each(mutations)('%s changes nothing when denied or in plan mode', async (tool, input, action) => {
      await put('a.txt', 'old');
      approve = false;
      failure(await call(tool, input));
      expect(requests).toHaveLength(1);
      failure(await call(tool, input, 'plan'));
      expect(requests).toHaveLength(1);
      expect(await fs.readdir(root)).toEqual(['a.txt']);
      expect(await get('a.txt')).toBe('old');
      expect(audits.map((entry) => [entry.action, entry.decision, entry.exitCode])).toEqual([
        [action, 'deny', null],
        [action, 'deny', null],
      ]);
      expect(audits[1]?.policyRule).toMatch(/^plan\./);
    });

    it.each(mutations)('%s audits an approved change', async (tool, input, action) => {
      await put('a.txt', 'old');
      expect((await call(tool, input)).ok).toBe(true);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        host: host ?? 'local',
        scope: host ? 'remote' : 'local',
        action,
        decision: 'allow',
        approvalSource: 'user',
        exitCode: 0,
        capabilities: [action === 'delete' ? 'delete' : 'write'],
      });
      expect(audits[0]?.path).toContain('path' in input ? (input.path as string) : 'a.txt');
      expect(requests[0]?.capabilities).toEqual(audits[0]?.capabilities);
    });

    it.each([
      ['readFile', { path: 'a.txt' }],
      ['listFiles', { path: '.' }],
      ['glob', { path: '.', pattern: '*' }],
      ['grep', { path: '.', pattern: 'old' }],
    ] as Array<[FileTool, Record<string, unknown>]>)('%s runs in plan mode without asking and is audited', async (tool, input) => {
      await put('a.txt', 'old');
      expect((await call(tool, input, 'plan')).ok).toBe(true);
      expect(requests).toHaveLength(0);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ action: 'read', decision: 'allow', risk: 'read-only', exitCode: 0 });
    });
  });
});
