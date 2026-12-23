import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Workspace } from '../../../src/core/workspace.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

const dirs: string[] = [];

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-local-tool-'));
  dirs.push(root);
  await fs.writeFile(path.join(root, 'deploy.sh'), '#!/bin/sh\necho deploy\n');
  const workspace = new Workspace(root);
  const approveLocalRead = vi.fn(async () => ({ approved: true, source: 'user' as const }));
  const approveLocalWrite = vi.fn(async () => ({ approved: true, source: 'user' as const }));
  const approveTransfer = vi.fn(async () => ({ approved: true, source: 'user' as const }));
  const append = vi.fn(async () => {});
  const readFile = vi.fn(async () => ({
    content: 'old remote',
    truncated: false,
    size: 10,
    mode: 0o644,
  }));
  const writeFileAtomic = vi.fn(async () => ({}));
  const sessions = {
    status: () => 'connected' as const,
    exec: vi.fn(),
    readFile,
    writeFile: vi.fn(),
    writeFileAtomic,
  };
  const executor = new ToolExecutor({
    sessions,
    classifier: {} as never,
    approvals: {
      approveLocalRead,
      approveLocalWrite,
      approveTransfer,
    } as never,
    audit: { append } as never,
    redactor: new Redactor(),
    sudo: {} as never,
    config: {
      concurrency: 1,
      maxOutputBytes: 1_000_000,
      maxCaptureBytes: 1_000_000,
      commandTimeoutMs: 30_000,
      failFast: false,
    },
    targets: targetRuntime([host('web-01')]),
  });
  const context: ToolContext = {
    taskId: 'task-local',
    prompt: 'local work',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    targetSet: new Set(['web-01']),
    signal: new AbortController().signal,
    workspace,
  };
  return {
    root,
    workspace,
    executor,
    context,
    approveLocalRead,
    approveLocalWrite,
    approveTransfer,
    writeFileAtomic,
    readFile,
    append,
  };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('local tools', () => {
  it('lists and reads inside the workspace', async () => {
    const { executor, context } = await setup();
    const list = await executor.listFiles({ scope: 'local', path: '' }, context);
    expect(list.ok).toBe(true);
    expect(list.results[0]?.stdout).toContain('deploy.sh');

    const read = await executor.readFile({ scope: 'local', path: 'deploy.sh' }, context);
    expect(read.ok).toBe(true);
    expect(read.results[0]?.stdout).toContain('echo deploy');
  });

  it('asks before writing and writes only after approval', async () => {
    const { executor, context, approveLocalWrite } = await setup();
    approveLocalWrite.mockResolvedValueOnce({ approved: false, source: 'user', reason: 'no' });
    const denied = await executor.writeFile(
      { scope: 'local', path: 'deploy.sh', content: 'blocked\n' },
      context,
    );
    expect(denied.ok).toBe(false);
    expect(approveLocalWrite).toHaveBeenCalledTimes(1);

    const allowed = await executor.writeFile(
      { scope: 'local', path: 'deploy.sh', content: '#!/bin/sh\necho next\n' },
      context,
    );
    expect(allowed.ok).toBe(true);
    expect(await fs.readFile(path.join(context.workspace!.root, 'deploy.sh'), 'utf8')).toContain(
      'echo next',
    );
  });

  it('does not count the approval wait as transfer time', async () => {
    const { executor, context, approveTransfer, append } = await setup();
    approveTransfer.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { approved: true, source: 'user' as const };
    });
    const uploaded = await executor.uploadFile(
      { hosts: ['web-01'], local_path: 'deploy.sh', remote_path: '/tmp/deploy.sh' },
      context,
    );
    const downloaded = await executor.downloadFile(
      { hosts: ['web-01'], remote_path: '/tmp/a.txt', local_path: 'a.txt' },
      context,
    );
    expect(approveTransfer).toHaveBeenCalledTimes(2);
    for (const result of [uploaded, downloaded]) {
      expect(result.ok).toBe(true);
      expect(result.results[0]?.durationMs).toBeLessThan(300);
    }
    for (const [entry] of append.mock.calls as unknown as Array<[{ durationMs: number }]>) {
      expect(entry.durationMs).toBeLessThan(300);
    }
  });

  it('uploads a workspace file after a transfer approval', async () => {
    const { executor, context, approveTransfer, writeFileAtomic } = await setup();
    const result = await executor.uploadFile(
      { hosts: ['web-01'], local_path: 'deploy.sh', remote_path: '/tmp/deploy.sh' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(approveTransfer).toHaveBeenCalledTimes(1);
    expect(approveTransfer).toHaveBeenCalledWith(
      'upload',
      'deploy.sh',
      '/tmp/deploy.sh',
      ['web-01'],
      expect.any(Number),
      expect.any(String),
      expect.any(String),
      expect.anything(),
      'linux',
    );
    expect(writeFileAtomic).toHaveBeenCalledWith(
      'web-01',
      '/tmp/deploy.sh',
      expect.stringContaining('echo deploy'),
      expect.objectContaining({ mode: 0o644, backup: true }),
    );
  });

  it('downloads a remote file without returning its contents', async () => {
    const { executor, context, approveTransfer } = await setup();
    const result = await executor.downloadFile(
      { hosts: ['web-01'], remote_path: '/etc/app.conf', local_path: 'app.conf' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(approveTransfer).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(path.join(context.workspace!.root, 'app.conf'), 'utf8')).toBe(
      'old remote',
    );
    expect(result.results[0]?.stdout).not.toContain('old remote');
    expect(result.results[0]?.stdout).toContain('sha256:');
    expect(result.data).toMatchObject({
      localPath: 'app.conf',
      remotePath: '/etc/app.conf',
      host: 'web-01',
      size: 10,
    });
  });

  it('does not write a download that the operator denies', async () => {
    const { executor, context, approveTransfer } = await setup();
    approveTransfer.mockResolvedValueOnce({ approved: false, source: 'user', reason: 'no' });
    const result = await executor.downloadFile(
      { hosts: ['web-01'], remote_path: '/etc/app.conf', local_path: 'app.conf' },
      context,
    );
    expect(result.ok).toBe(false);
    await expect(fs.access(path.join(context.workspace!.root, 'app.conf'))).rejects.toThrow();
  });

  it('refuses a binary download before asking for approval', async () => {
    const { executor, context, approveTransfer, readFile } = await setup();
    readFile.mockResolvedValueOnce({
      content: 'a\u0000b',
      truncated: false,
      size: 3,
      mode: 0o644,
    });
    const result = await executor.downloadFile(
      { hosts: ['web-01'], remote_path: '/etc/blob', local_path: 'blob.bin' },
      context,
    );
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/binary/i);
    expect(approveTransfer).not.toHaveBeenCalled();
  });

  it('matches a glob whose pattern repeats the search path', async () => {
    const { executor, context, root } = await setup();
    await fs.mkdir(path.join(root, 'src', 'nested'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'nested', 'file.ts'), 'export {};\n');

    const result = await executor.glob(
      { scope: 'local', pattern: 'src/**/*.ts', path: 'src' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toContain('nested/file.ts');

    const workspaceRelative = await executor.glob(
      { scope: 'local', pattern: 'src/**/*.ts' },
      context,
    );
    expect(workspaceRelative.ok).toBe(true);
    expect(workspaceRelative.results[0]?.stdout).toContain('src/nested/file.ts');
  });

  it('reads numbered line ranges', async () => {
    const { executor, context } = await setup();
    const result = await executor.readFile(
      { scope: 'local', path: 'deploy.sh', line_offset: 2, line_limit: 1 },
      context,
    );
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toBe('2: echo deploy');
    expect(result.summary).toContain('lines 2-2');
  });

  it('edits one exact match after approval', async () => {
    const { executor, context, approveLocalWrite } = await setup();
    const result = await executor.editFile(
      { scope: 'local', path: 'deploy.sh', old_text: 'echo deploy', new_text: 'echo next' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(approveLocalWrite).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(path.join(context.workspace!.root, 'deploy.sh'), 'utf8')).toContain(
      'echo next',
    );
  });

  it('applies several edits in one approval', async () => {
    const { executor, context, approveLocalWrite, root } = await setup();
    await fs.writeFile(path.join(root, 'deploy.sh'), 'a=1\nb=2\n');

    const result = await executor.multiEdit(
      {
        scope: 'local',
        path: 'deploy.sh',
        edits: [
          { old_text: 'a=1', new_text: 'a=3' },
          { old_text: 'b=2', new_text: 'b=4' },
        ],
      },
      context,
    );

    expect(result.ok).toBe(true);
    expect(approveLocalWrite).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(path.join(root, 'deploy.sh'), 'utf8')).toBe('a=3\nb=4\n');
  });

  it('does not write when a later multi-edit step fails', async () => {
    const { executor, context, approveLocalWrite, root } = await setup();
    await fs.writeFile(path.join(root, 'deploy.sh'), 'a=1\nb=2\n');

    const result = await executor.multiEdit(
      {
        scope: 'local',
        path: 'deploy.sh',
        edits: [
          { old_text: 'a=1', new_text: 'a=3' },
          { old_text: 'missing', new_text: 'x' },
        ],
      },
      context,
    );

    expect(result.ok).toBe(false);
    expect(approveLocalWrite).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(root, 'deploy.sh'), 'utf8')).toBe('a=1\nb=2\n');
  });

  it('replaces every occurrence only with replace_all', async () => {
    const { executor, context, root } = await setup();
    await fs.writeFile(path.join(root, 'deploy.sh'), 'echo deploy\necho deploy\n');

    const refused = await executor.editFile(
      { scope: 'local', path: 'deploy.sh', old_text: 'echo deploy', new_text: 'echo next' },
      context,
    );
    expect(refused.ok).toBe(false);

    const result = await executor.editFile(
      { scope: 'local', path: 'deploy.sh', old_text: 'echo deploy', new_text: 'echo next', replace_all: true },
      context,
    );
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('all occurrences');
    expect(await fs.readFile(path.join(root, 'deploy.sh'), 'utf8')).toBe('echo next\necho next\n');
  });
});
