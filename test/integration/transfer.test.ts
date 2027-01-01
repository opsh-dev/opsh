import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SFTPWrapper } from 'ssh2';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionManager } from '../../src/ssh/manager.js';
import type { ApprovedUpload, RemoteFileStat, TransferLimits, TransferSession } from '../../src/ssh/transfer.js';
import { externalHost, LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

async function* chunks(data: Buffer, onChunk: (offset: number) => void | Promise<void> = () => {}): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < data.length; offset += 32_768) {
    await onChunk(offset);
    yield data.subarray(offset, offset + 32_768);
  }
}

describe.skipIf(!sshdAvailable).each([
  { name: 'SFTP', sftpArgs: '' },
  // These need an sshd of their own. The sudo stand-in keeps the login user; sudo.test.ts covers a real one.
  ...(externalHost
    ? []
    : [
        { name: 'SFTP without hard links and atomic rename', sftpArgs: '-P hardlink,posix-rename,fsync' },
        { name: 'sudo', sftpArgs: '', sudo: {} },
      ]),
])('streaming transfers over real SSH: $name', ({ sftpArgs, sudo }) => {
  let fixture: LocalSshd;
  let manager: ConnectionManager;
  let dir: string;
  let bin: string;
  const limits = { idleTimeoutMs: 5_000 };

  beforeAll(async () => {
    bin = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-bin-'));
    await fs.writeFile(path.join(bin, 'sudo'), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
    fixture = await LocalSshd.create({ sftpArgs, path: `${bin}:/usr/bin:/bin` });
    manager = new ConnectionManager({
      hosts: [fixture.hostConfig('web-01', { platform: 'linux' })],
      app: testAppConfig(),
      ssh: testSshConfig(fixture.knownHostsFile),
      prompts: noPrompts,
    });
    await manager.connect('web-01');
  });
  afterAll(async () => {
    await manager?.shutdown();
    await fixture?.stop();
    await fs.rm(bin, { recursive: true, force: true });
  });
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-transfer-'));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  const session = async <T>(run: (transfers: TransferSession) => Promise<T>, patch: Partial<TransferLimits> = {}): Promise<T> => {
    const transfers = await manager.openTransfers('web-01', { ...limits, ...patch }, sudo);
    try {
      return await run(transfers);
    } finally {
      transfers.close();
    }
  };
  const upload = (
    target: string,
    data: Buffer,
    patch: Partial<ApprovedUpload & TransferLimits> = {},
    source: AsyncIterable<Buffer> = chunks(data),
  ) => session((transfers) => transfers.upload(target, source, { size: data.length, hash: sha256(data), ...patch }), patch);
  const stat = (target: string) => session((transfers) => transfers.stat(target));
  const download = (
    target: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    onProgress?: (bytes: number) => void,
  ) => session((transfers) => transfers.download(target, approved, write, onProgress));
  /** A script that lost its input cleans up on its own, just after the transfer failed. */
  const files = async (expected: string[]): Promise<void> => {
    await vi.waitFor(async () => expect((await fs.readdir(dir)).sort()).toEqual(expected), 3_000);
  };

  it('copies binary files of any size both ways, byte for byte', async () => {
    for (const size of [0, 1, 32_768, 32_769, 20 * 1024 * 1024 + 7]) {
      const data = randomBytes(size);
      const target = path.join(dir, `file-${size}`);
      let sent = 0;
      expect(await upload(target, data, { onProgress: (bytes) => (sent += bytes) })).toEqual({});
      expect(sent).toBe(size);
      expect((await fs.readFile(target)).equals(data)).toBe(true);

      const received: Buffer[] = [];
      const approved = await stat(target);
      expect(approved.size).toBe(size);
      let copied = 0;
      const result = await download(
        target,
        approved,
        async (chunk) => void received.push(chunk),
        (bytes) => (copied += bytes),
      );
      expect(result).toEqual({ changed: false });
      expect(copied).toBe(size);
      expect(Buffer.concat(received).equals(data)).toBe(true);
    }
  }, 30_000);

  it('replaces a file, keeps its mode, and keeps the last version as backup', async () => {
    const target = path.join(dir, 'app');
    await fs.writeFile(target, 'one', { mode: 0o750 });
    for (const [previous, next] of [['one', 'two'], ['two', 'three']] as const) {
      expect(await upload(target, Buffer.from(next))).toEqual({ backupPath: `${target}.opsh.bak` });
      expect(await fs.readFile(target, 'utf8')).toBe(next);
      expect(await fs.readFile(`${target}.opsh.bak`, 'utf8')).toBe(previous);
      expect((await fs.stat(target)).mode & 0o777).toBe(0o750);
    }
    await files(['app', 'app.opsh.bak']);
  });

  it.skipIf(sudo)('keeps the previous version when it cannot become the backup', async () => {
    const target = path.join(dir, 'app');
    await fs.writeFile(target, 'old');
    await expect(
      session((transfers) => {
        const { sftp } = transfers as unknown as { sftp: SFTPWrapper };
        const rename = sftp.rename.bind(sftp);
        sftp.rename = (from, to, done) =>
          to.endsWith('.opsh.bak') ? done(new Error('disk trouble')) : rename(from, to, done);
        const data = Buffer.from('new');
        return transfers.upload(target, chunks(data), { size: data.length, hash: sha256(data) });
      }),
    ).rejects.toThrow(/was replaced, but its previous version .* is in .*disk trouble/);
    expect(await fs.readFile(target, 'utf8')).toBe('new');
    const [kept, ...others] = (await fs.readdir(dir)).filter((name) => name !== 'app');
    expect(others).toEqual([]);
    expect(await fs.readFile(path.join(dir, kept!), 'utf8')).toBe('old');
  });

  it('leaves the target alone when the content is not what was approved', async () => {
    const target = path.join(dir, 'app');
    await fs.writeFile(target, 'old');
    await expect(upload(target, Buffer.from('new'), { hash: sha256(Buffer.from('approved')) })).rejects.toThrow(
      'changed after it was approved',
    );
    expect(await fs.readFile(target, 'utf8')).toBe('old');
    await files(['app']);
  });

  it('does not overwrite a target that changed during the upload', async () => {
    const target = path.join(dir, 'app');
    await fs.writeFile(target, 'old');
    const data = randomBytes(100_000);
    await expect(
      upload(target, data, {}, chunks(data, (offset) => (offset === 65_536 ? fs.writeFile(target, 'someone else') : undefined))),
    ).rejects.toThrow('changed during the upload');
    expect(await fs.readFile(target, 'utf8')).toBe('someone else');
    await files(['app']);
  });

  it('stops on cancel and removes the partial file', async () => {
    const target = path.join(dir, 'app');
    const data = randomBytes(10 * 1024 * 1024);
    const abort = new AbortController();
    await expect(
      upload(target, data, { signal: abort.signal }, chunks(data, (offset) => (offset === 5 * 1024 * 1024 ? abort.abort() : undefined))),
    ).rejects.toThrow('cancelled');
    await files([]);
  });

  it('gives up when nothing moves', async () => {
    const data = randomBytes(100_000);
    await expect(
      upload(path.join(dir, 'app'), data, { idleTimeoutMs: 1_500 }, chunks(data, (offset) => (offset === 65_536 ? new Promise(() => {}) : undefined))),
    ).rejects.toThrow('stalled');
    await files([]);
  });

  it('refuses links and directories', async () => {
    await fs.writeFile(path.join(dir, 'real'), 'x');
    await fs.symlink(path.join(dir, 'real'), path.join(dir, 'link'));
    await expect(upload(path.join(dir, 'link'), Buffer.from('y'))).rejects.toThrow('symbolic link');
    await expect(upload(dir, Buffer.from('y'))).rejects.toThrow('not a regular file');
    expect(await stat(dir)).toMatchObject({ directory: true });
    await expect(download(dir, { size: 0, mtimeMs: 0 }, async () => {})).rejects.toThrow('not a regular file');
    await expect(stat(path.join(dir, 'none'))).rejects.toThrow('No such file');
  });

  it('lists a directory without following links or being misled by names', async () => {
    const outside = await fs.mkdtemp(path.join(bin, 'outside-'));
    await fs.writeFile(path.join(outside, 'shadow'), 'secret');
    await fs.mkdir(path.join(dir, 'conf d', 'empty'), { recursive: true });
    await fs.writeFile(path.join(dir, 'conf d', "it's $(x).conf"), 'abc');
    await fs.writeFile(path.join(dir, 'run'), '', { mode: 0o755 });
    await fs.writeFile(path.join(dir, 'run.opsh.bak'), '');
    await fs.symlink(outside, path.join(dir, 'link'));
    // Printed one per line, this looks like ./link/shadow.
    await fs.mkdir(path.join(dir, 'x\n.', 'link'), { recursive: true });
    await fs.writeFile(path.join(dir, 'x\n.', 'link', 'shadow'), '');
    const tree = await session((transfers) => transfers.list(dir, 100));
    expect(tree.directories).toEqual(['conf d', 'conf d/empty']);
    expect(tree.files.sort((a, b) => a.path.localeCompare(b.path))).toMatchObject([
      { path: "conf d/it's $(x).conf", size: 3, executable: false },
      { path: 'run', size: 0, executable: true },
    ]);
    expect(tree.skipped).toBeGreaterThanOrEqual(3);
    await expect(session((transfers) => transfers.list(dir, 4))).rejects.toThrow('more than 4 entries');
    await expect(session((transfers) => transfers.list(path.join(dir, 'none'), 4))).rejects.toThrow('No such file');
  });

  it('tells what paths are, creates directories, and respects what was approved', async () => {
    await fs.writeFile(path.join(dir, 'file'), 'old');
    await fs.symlink(dir, path.join(dir, 'link'));
    const at = (name: string): string => path.join(dir, name);
    const kinds = () => session((transfers) => transfers.kinds([dir, at('file'), at('link'), at('a b'), at('a b/c')]));
    expect(await kinds()).toEqual(['directory', 'file', 'link', 'missing', 'missing']);
    await session((transfers) => transfers.makeDirectories([at('a b'), at('a b/c')]));
    expect(await kinds()).toEqual(['directory', 'file', 'link', 'directory', 'directory']);
    await expect(session((transfers) => transfers.makeDirectories([at('file')]))).rejects.toThrow();

    await expect(upload(at('file'), Buffer.from('new'), { replaces: false })).rejects.toThrow('created during approval');
    await expect(upload(at('gone'), Buffer.from('new'), { replaces: true })).rejects.toThrow('removed during approval');
    await upload(at('tool'), Buffer.from('new'), { replaces: false, mode: 0o755 });
    expect((await fs.stat(at('tool'))).mode & 0o777).toBe(0o755);
    await files(['a b', 'file', 'link', 'tool']);
  });

  it('copies the approved part of a growing file and says so, but refuses a shorter one', async () => {
    const target = path.join(dir, 'app.log');
    await fs.writeFile(target, 'line 1\n');
    const approved = await stat(target);
    await fs.appendFile(target, 'line 2\n');
    let received = '';
    const write = async (chunk: Buffer): Promise<void> => void (received += chunk.toString());
    expect(await download(target, approved, write)).toEqual({ changed: true });
    expect(received).toBe('line 1\n');
    await fs.writeFile(target, '');
    await expect(download(target, approved, write)).rejects.toThrow('became shorter');
  });
});
