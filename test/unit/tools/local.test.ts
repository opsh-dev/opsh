import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Workspace } from '../../../src/core/workspace.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import type { ToolContext, ToolResult } from '../../../src/tools/executor/types.js';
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
  const uploaded: Buffer[] = [];
  const uploadFile = vi.fn(async (_path: string, source: AsyncIterable<Buffer>, _options: unknown) => {
    for await (const chunk of source) uploaded.push(chunk);
    return {};
  });
  const remote = { content: Buffer.from('old remote'), changed: false };
  const statFile = vi.fn(async () => ({ size: remote.content.length, mtimeMs: 1 }));
  const downloadFile = vi.fn(async (_path: string, _stat: unknown, write: (chunk: Buffer) => Promise<void>) => {
    await write(remote.content);
    return { changed: remote.changed };
  });
  const openTransfers = vi.fn(async () => ({
    stat: statFile,
    upload: uploadFile,
    download: downloadFile,
    close: () => {},
  }));
  const sessions = {
    openTransfers,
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
    openTransfers,
    uploadFile,
    uploaded,
    downloadFile,
    statFile,
    remote,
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
    const { executor, context, approveTransfer, openTransfers, uploadFile, uploaded } = await setup();
    const result = await executor.uploadFile(
      { hosts: ['web-01'], local_path: 'deploy.sh', remote_path: '/tmp/deploy.sh' },
      context,
    );
    expect(result.ok).toBe(true);
    expect(approveTransfer).toHaveBeenCalledTimes(1);
    expect(approveTransfer).toHaveBeenCalledWith(
      {
        direction: 'upload',
        localPath: 'deploy.sh',
        remotePath: '/tmp/deploy.sh',
        hosts: ['web-01'],
        size: 22,
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        text: '#!/bin/sh\necho deploy\n',
        platform: 'linux',
        sudo: false,
      },
      context.signal,
    );
    expect(openTransfers).toHaveBeenCalledWith('web-01', { idleTimeoutMs: 30_000, signal: context.signal }, undefined);
    expect(uploadFile).toHaveBeenCalledWith(
      '/tmp/deploy.sh',
      expect.anything(),
      expect.objectContaining({ size: 22, hash: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    );
    expect(Buffer.concat(uploaded).toString()).toBe('#!/bin/sh\necho deploy\n');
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
    expect(result.results[0]?.stdout).toContain('sha256 starts with:');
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

  const binary = Buffer.from([0, 255, 254, 1, 0xc3, 0x28, 10, 13]);

  it('uploads and downloads binary content byte for byte, without showing it', async () => {
    const { executor, context, root, approveTransfer, uploaded, remote } = await setup();
    await fs.writeFile(path.join(root, 'app.bin'), binary);
    const up = await executor.uploadFile({ hosts: ['web-01'], local_path: 'app.bin', remote_path: '/tmp/app.bin' }, context);
    expect(up.ok).toBe(true);
    expect(Buffer.concat(uploaded)).toEqual(binary);
    expect((approveTransfer.mock.calls[0] as unknown[])[0]).not.toHaveProperty('text');

    remote.content = binary;
    const down = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/tmp/app.bin', local_path: 'copy.bin' }, context);
    expect(down.ok).toBe(true);
    expect(await fs.readFile(path.join(root, 'copy.bin'))).toEqual(binary);
  });

  it('shows a hash that redaction leaves readable', async () => {
    const { executor, context, root } = await setup();
    const up = await executor.uploadFile({ hosts: ['web-01'], local_path: 'deploy.sh', remote_path: '/tmp/a' }, context);
    const down = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/tmp/a', local_path: 'a' }, context);
    const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 32);
    const shown = (result: ToolResult): string => new Redactor().redactObject(result).results[0]!.stdout;
    expect(shown(up)).toContain(sha(await fs.readFile(path.join(root, 'deploy.sh'))));
    expect(shown(down)).toContain(sha(await fs.readFile(path.join(root, 'a'))));
  });

  it('reads nothing from the host before a download is approved', async () => {
    const { executor, context, approveTransfer, downloadFile } = await setup();
    approveTransfer.mockImplementationOnce(async () => {
      expect(downloadFile).not.toHaveBeenCalled();
      return { approved: false, source: 'user' as const };
    });
    await executor.downloadFile({ hosts: ['web-01'], remote_path: '/etc/app.conf', local_path: 'app.conf' }, context);
    expect(approveTransfer).toHaveBeenCalledTimes(1);
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it('refuses a file above the limit before asking', async () => {
    const { executor, context, approveTransfer, statFile } = await setup();
    statFile.mockResolvedValueOnce({ size: 1024 ** 3 + 1, mtimeMs: 1 });
    const result = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/big', local_path: 'big' }, context);
    expect(result.summary).toContain('larger than 1073741824 bytes');
    expect(approveTransfer).not.toHaveBeenCalled();
  });

  it('keeps the local file when a download fails, and audits the failure', async () => {
    const { executor, context, root, downloadFile, append } = await setup();
    downloadFile.mockImplementationOnce(async (_path, _stat, write) => {
      await write(Buffer.from('half'));
      throw new Error('connection lost');
    });
    const result = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/a', local_path: 'deploy.sh' }, context);
    expect(result).toMatchObject({ ok: false, summary: 'connection lost' });
    expect(await fs.readFile(path.join(root, 'deploy.sh'), 'utf8')).toContain('echo deploy');
    expect(await fs.readdir(root)).toEqual(['deploy.sh']);
    expect(append).toHaveBeenLastCalledWith(expect.objectContaining({ decision: 'allow', exitCode: 1 }));
  });

  it('keeps a backup, and refuses to replace a local file that changed meanwhile', async () => {
    const { executor, context, root, approveTransfer } = await setup();
    const target = path.join(root, 'deploy.sh');
    const download = () =>
      executor.downloadFile({ hosts: ['web-01'], remote_path: '/a', local_path: 'deploy.sh' }, context);
    approveTransfer.mockImplementationOnce(async () => {
      await fs.writeFile(target, 'edited');
      return { approved: true, source: 'user' as const };
    });
    expect((await download()).summary).toContain('changed during the transfer');
    expect(await fs.readFile(target, 'utf8')).toBe('edited');

    expect((await download()).ok).toBe(true);
    expect(await fs.readFile(target, 'utf8')).toBe('old remote');
    expect(await fs.readFile(`${target}.opsh.bak`, 'utf8')).toBe('edited');
  });

  it('starts progress under the host names of the result, so no row stays running', async () => {
    const { executor, context } = await setup();
    const started: string[] = [];
    executor.setEventHandlers({ onEvent: (event) => void (event.type === 'host-start' && started.push(event.host)) });
    const up = await executor.uploadFile({ hosts: ['web-01'], local_path: 'deploy.sh', remote_path: '/a' }, context);
    const down = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/a', local_path: 'a' }, context);
    expect(started).toEqual([up, down].map((result) => result.results[0]!.host));
  });

  it('says when the remote file changed while it was copied', async () => {
    const { executor, context, remote } = await setup();
    remote.changed = true;
    const result = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/var/log/app.log', local_path: 'app.log' }, context);
    expect(result.results[0]?.stdout).toContain('note: the remote file changed during the transfer');
  });

  it('does not follow a link out of the workspace in either direction', async () => {
    const { executor, context, root, uploadFile } = await setup();
    await fs.symlink('/etc/hostname', path.join(root, 'link'));
    const up = await executor.uploadFile({ hosts: ['web-01'], local_path: 'link', remote_path: '/tmp/x' }, context);
    const down = await executor.downloadFile({ hosts: ['web-01'], remote_path: '/a', local_path: 'link' }, context);
    expect(up.ok || down.ok).toBe(false);
    expect(uploadFile).not.toHaveBeenCalled();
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
