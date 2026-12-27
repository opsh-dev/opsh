import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Redactor } from '../../../src/safety/redaction.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

function context(hosts = ['web-01']): ToolContext {
  return {
    taskId: 'task-1',
    prompt: 'edit a file',
    targetExpression: 'web-01',
    targetHosts: hosts,
    targetSet: new Set(hosts),
    signal: new AbortController().signal,
  };
}

function setup(readFile: ReturnType<typeof vi.fn>, hosts = ['web-01']) {
  const approveWrite = vi.fn(async () => ({ approved: true, source: 'user' as const }));
  const approveRead = vi.fn(async () => ({ approved: true, source: 'user' as const }));
  const writeFileAtomic = vi.fn(async (..._args: unknown[]) => ({}));
  const append = vi.fn(async () => {});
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
    approvals: { approveWrite, approveRead } as never,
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
    targets: targetRuntime(hosts.map((name) => host(name))),
  });
  return { executor, approveWrite, approveRead, writeFileAtomic, append };
}

const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe('remote file reads', () => {
  it('asks before reading a sensitive file and returns it when approved', async () => {
    const readFile = vi.fn(async () => ({
      content: 'root:x:0:0',
      truncated: false,
      size: 11,
      mode: 0o640,
    }));
    const { executor, approveRead } = setup(readFile);

    const result = await executor.readFile(
      { hosts: ['web-01'], path: '/etc/shadow' },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(approveRead).toHaveBeenCalledWith(
      ['web-01'],
      '/etc/shadow',
      expect.anything(),
      'sensitive',
    );
  });

  it('blocks a sensitive read the operator denies', async () => {
    const readFile = vi.fn(async () => ({ content: 'secret', truncated: false, size: 6 }));
    const { executor, approveRead } = setup(readFile);
    approveRead.mockResolvedValueOnce({ approved: false, source: 'user', reason: 'no' });

    const result = await executor.readFile(
      { hosts: ['web-01'], path: '/root/.ssh/id_ed25519' },
      context(),
    );

    expect(result.ok).toBe(false);
    expect(result.results[0]?.status).toBe('blocked');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('does not ask for ordinary readable files', async () => {
    const readFile = vi.fn(async () => ({ content: 'log', truncated: false, size: 3 }));
    const { executor, approveRead } = setup(readFile);

    const result = await executor.readFile(
      { hosts: ['web-01'], path: '/var/log/app.log' },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(approveRead).not.toHaveBeenCalled();
  });

  it('audits a read blocked by target containment', async () => {
    const readFile = vi.fn(async () => ({ content: 'x', truncated: false, size: 1 }));
    const { executor, append } = setup(readFile);

    const result = await executor.readFile(
      { hosts: ['db-01'], path: '/etc/shadow' },
      context(),
    );

    expect(result.ok).toBe(false);
    expect(readFile).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'db-01',
        action: 'read',
        decision: 'deny',
        rule: 'target.containment',
      }),
    );
  });
});

describe('remote file writes', () => {
  it('preserves the existing mode and sends the approved snapshot', async () => {
    const readFile = vi.fn(async () => ({
      content: 'old',
      truncated: false,
      size: 3,
      mode: 0o600,
      uid: 1000,
      gid: 1000,
      mtimeMs: 1234,
    }));
    const { executor, writeFileAtomic } = setup(readFile);

    const result = await executor.writeFile(
      { hosts: ['web-01'], path: '/etc/secret', content: 'new' },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(writeFileAtomic).toHaveBeenCalledWith(
      'web-01',
      '/etc/secret',
      'new',
      expect.objectContaining({
        mode: 0o600,
        backup: true,
        expected: expect.objectContaining({
          exists: true,
          size: 3,
          mode: 0o600,
          uid: 1000,
          gid: 1000,
          hash: hash('old'),
        }),
      }),
    );
  });

  it('fails instead of treating an unreadable file as new', async () => {
    const readFile = vi.fn(async () => {
      throw Object.assign(new Error('permission denied'), { code: 3 });
    });
    const { executor, approveWrite, writeFileAtomic } = setup(readFile);

    const result = await executor.writeFile(
      { hosts: ['web-01'], path: '/etc/secret', content: 'new' },
      context(),
    );

    expect(result.ok).toBe(false);
    expect(result.results[0]?.error).toContain('permission denied');
    expect(approveWrite).not.toHaveBeenCalled();
    expect(writeFileAtomic).not.toHaveBeenCalled();
  });

  it('refuses to overwrite a file whose content was truncated', async () => {
    const readFile = vi.fn(async () => ({
      content: 'partial',
      truncated: true,
      size: 2 * 1024 * 1024,
      mode: 0o600,
    }));
    const { executor, approveWrite, writeFileAtomic } = setup(readFile);

    const result = await executor.writeFile(
      { hosts: ['web-01'], path: '/var/log/big', content: 'new' },
      context(),
    );

    expect(result.ok).toBe(false);
    expect(result.results[0]?.error).toContain('refusing to overwrite truncated content');
    expect(approveWrite).not.toHaveBeenCalled();
    expect(writeFileAtomic).not.toHaveBeenCalled();
  });

  it('treats only a missing file as a new file', async () => {
    const readFile = vi.fn(async () => {
      throw Object.assign(new Error('no such file'), { code: 2 });
    });
    const { executor, writeFileAtomic } = setup(readFile);

    const result = await executor.writeFile(
      { hosts: ['web-01'], path: '/tmp/new', content: 'new' },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(writeFileAtomic).toHaveBeenCalledWith(
      'web-01',
      '/tmp/new',
      'new',
      expect.objectContaining({
        mode: 0o644,
        backup: false,
        expected: expect.objectContaining({ exists: false }),
      }),
    );
  });

  it('reads numbered line ranges remotely', async () => {
    const readFile = vi.fn(async () => ({
      content: 'a\nb\nc\n',
      truncated: false,
      size: 6,
      mode: 0o644,
    }));
    const { executor } = setup(readFile);

    const result = await executor.readFile(
      { scope: 'remote', hosts: ['web-01'], path: '/tmp/f', line_offset: 2, line_limit: 2 },
      context(),
    );
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toBe('2: b\n3: c');
  });

  it('edits one exact match and preserves the mode', async () => {
    const readFile = vi.fn(async () => ({
      content: 'a=1\nb=2\n',
      truncated: false,
      size: 8,
      mode: 0o640,
      uid: 1000,
      gid: 1000,
    }));
    const { executor, approveWrite, writeFileAtomic } = setup(readFile);

    const result = await executor.editFile(
      { hosts: ['web-01'], path: '/etc/app.conf', old_text: 'a=1', new_text: 'a=3' },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(approveWrite).toHaveBeenCalledWith(
      [{ hosts: ['web-01'], diff: expect.stringContaining('-a=1') }],
      '/etc/app.conf',
      expect.anything(),
      'critical',
      false,
    );
    expect(writeFileAtomic).toHaveBeenCalledWith(
      'web-01',
      '/etc/app.conf',
      'a=3\nb=2\n',
      expect.objectContaining({ mode: 0o640, backup: true }),
    );
    expect(result.results[0]?.diff).toContain('-a=1');
    expect(result.results[0]?.diff).toContain('+a=3');
  });

  it('asks once for several hosts and writes only those the edit applies to', async () => {
    const contents: Record<string, string> = { 'web-01': 'a=1\n', 'web-02': 'a=1\n', 'web-03': 'b=1\n' };
    const readFile = vi.fn(async (name: string) => ({
      content: contents[name]!,
      truncated: false,
      size: 4,
      mode: 0o644,
    }));
    const names = Object.keys(contents);
    const { executor, approveWrite, writeFileAtomic } = setup(readFile, names);
    const call = { hosts: names, path: '/srv/app.conf', old_text: 'a=1', new_text: 'a=2' };
    const result = await executor.editFile(call, context(names));

    expect(approveWrite).toHaveBeenCalledTimes(1);
    expect(approveWrite).toHaveBeenCalledWith(
      [{ hosts: ['web-01', 'web-02'], diff: expect.stringContaining('+a=2') }],
      '/srv/app.conf',
      expect.anything(),
      'normal',
      false,
    );
    expect(writeFileAtomic.mock.calls.map((args: unknown[]) => args[0])).toEqual(['web-01', 'web-02']);
    expect(result.ok).toBe(false);
    expect(result.results.map((entry) => entry.status)).toEqual(['ok', 'ok', 'failed']);

    approveWrite.mockResolvedValueOnce({ approved: false, source: 'user' });
    writeFileAtomic.mockClear();
    const denied = await executor.editFile(call, context(names));
    expect(denied.ok).toBe(false);
    expect(writeFileAtomic).not.toHaveBeenCalled();
  });

  it('refuses an edit whose old_text is not unique', async () => {
    const readFile = vi.fn(async () => ({
      content: 'x\nx\n',
      truncated: false,
      size: 4,
      mode: 0o600,
    }));
    const { executor, approveWrite, writeFileAtomic } = setup(readFile);

    const result = await executor.editFile(
      { hosts: ['web-01'], path: '/etc/app.conf', old_text: 'x', new_text: 'y' },
      context(),
    );

    expect(result.ok).toBe(false);
    expect(result.results[0]?.error).toContain('found 2 matches');
    expect(approveWrite).not.toHaveBeenCalled();
    expect(writeFileAtomic).not.toHaveBeenCalled();
  });

  it('applies several remote edits in one write', async () => {
    const readFile = vi.fn(async () => ({
      content: 'a=1\nb=2\n',
      truncated: false,
      size: 8,
      mode: 0o640,
    }));
    const { executor, approveWrite, writeFileAtomic } = setup(readFile);

    const result = await executor.multiEdit(
      {
        hosts: ['web-01'],
        path: '/etc/app.conf',
        edits: [
          { old_text: 'a=1', new_text: 'a=3' },
          { old_text: 'b=2', new_text: 'b=4' },
        ],
      },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(approveWrite).toHaveBeenCalledTimes(1);
    expect(writeFileAtomic).toHaveBeenCalledWith(
      'web-01',
      '/etc/app.conf',
      'a=3\nb=4\n',
      expect.objectContaining({ mode: 0o640, backup: true }),
    );
  });

  it('replaces every occurrence when replace_all is true', async () => {
    const readFile = vi.fn(async () => ({
      content: 'a=1\na=1\n',
      truncated: false,
      size: 8,
      mode: 0o640,
    }));
    const { executor, writeFileAtomic } = setup(readFile);

    const result = await executor.editFile(
      {
        hosts: ['web-01'],
        path: '/etc/app.conf',
        old_text: 'a=1',
        new_text: 'a=3',
        replace_all: true,
      },
      context(),
    );

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('all occurrences');
    expect(writeFileAtomic).toHaveBeenCalledWith(
      'web-01',
      '/etc/app.conf',
      'a=3\na=3\n',
      expect.objectContaining({ mode: 0o640, backup: true }),
    );
  });
});
