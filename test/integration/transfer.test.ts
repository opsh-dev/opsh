import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConnectionManager } from '../../src/ssh/manager.js';
import type { UploadOptions } from '../../src/ssh/sftpTransfer.js';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

async function* chunks(data: Buffer, onChunk: (offset: number) => void | Promise<void> = () => {}): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < data.length; offset += 32_768) {
    await onChunk(offset);
    yield data.subarray(offset, offset + 32_768);
  }
}

describe.skipIf(!sshdAvailable).each([
  ['OpenSSH', undefined],
  ['a server without hard links and atomic rename', '-P hardlink,posix-rename,fsync'],
])('streaming transfers over real SFTP: %s', (_name, sftpArgs) => {
  let fixture: LocalSshd;
  let manager: ConnectionManager;
  let dir: string;
  const limits = { idleTimeoutMs: 5_000 };

  beforeAll(async () => {
    fixture = await LocalSshd.create(sftpArgs ? { sftpArgs } : {});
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
  });
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-transfer-'));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  const upload = (
    target: string,
    data: Buffer,
    patch: Partial<UploadOptions> = {},
    source: AsyncIterable<Buffer> = chunks(data),
  ) => manager.uploadFile('web-01', target, source, { ...limits, size: data.length, hash: sha256(data), ...patch });

  it('copies binary files of any size both ways, byte for byte', async () => {
    for (const size of [0, 1, 32_768, 32_769, 20 * 1024 * 1024 + 7]) {
      const data = randomBytes(size);
      const target = path.join(dir, `file-${size}`);
      let sent = 0;
      expect(await upload(target, data, { onProgress: (bytes) => (sent += bytes) })).toEqual({});
      expect(sent).toBe(size);
      expect((await fs.readFile(target)).equals(data)).toBe(true);

      const received: Buffer[] = [];
      const stat = await manager.statFile('web-01', target, limits);
      expect(stat.size).toBe(size);
      let copied = 0;
      const result = await manager.downloadFile('web-01', target, stat, async (chunk) => void received.push(chunk), {
        ...limits,
        onProgress: (bytes) => (copied += bytes),
      });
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
    expect((await fs.readdir(dir)).sort()).toEqual(['app', 'app.opsh.bak']);
  });

  it('leaves the target alone when the content is not what was approved', async () => {
    const target = path.join(dir, 'app');
    await fs.writeFile(target, 'old');
    await expect(upload(target, Buffer.from('new'), { hash: sha256(Buffer.from('approved')) })).rejects.toThrow(
      'changed after it was approved',
    );
    expect(await fs.readFile(target, 'utf8')).toBe('old');
    expect(await fs.readdir(dir)).toEqual(['app']);
  });

  it('does not overwrite a target that changed during the upload', async () => {
    const target = path.join(dir, 'app');
    await fs.writeFile(target, 'old');
    const data = randomBytes(100_000);
    await expect(
      upload(target, data, {}, chunks(data, (offset) => (offset === 65_536 ? fs.writeFile(target, 'someone else') : undefined))),
    ).rejects.toThrow('changed during the upload');
    expect(await fs.readFile(target, 'utf8')).toBe('someone else');
    expect(await fs.readdir(dir)).toEqual(['app']);
  });

  it('stops on cancel and removes the partial file', async () => {
    const target = path.join(dir, 'app');
    const data = randomBytes(10 * 1024 * 1024);
    const abort = new AbortController();
    await expect(
      upload(target, data, { signal: abort.signal }, chunks(data, (offset) => (offset === 5 * 1024 * 1024 ? abort.abort() : undefined))),
    ).rejects.toThrow('cancelled');
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('gives up when nothing moves', async () => {
    const data = randomBytes(100_000);
    await expect(
      upload(path.join(dir, 'app'), data, { idleTimeoutMs: 300 }, chunks(data, (offset) => (offset === 65_536 ? new Promise(() => {}) : undefined))),
    ).rejects.toThrow('stalled');
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('refuses links and directories', async () => {
    await fs.writeFile(path.join(dir, 'real'), 'x');
    await fs.symlink(path.join(dir, 'real'), path.join(dir, 'link'));
    await expect(upload(path.join(dir, 'link'), Buffer.from('y'))).rejects.toThrow('symbolic link');
    await expect(upload(dir, Buffer.from('y'))).rejects.toThrow('not a regular file');
    await expect(manager.statFile('web-01', dir, limits)).rejects.toThrow('not a regular file');
    await expect(manager.statFile('web-01', path.join(dir, 'none'), limits)).rejects.toThrow('No such file');
  });

  it('copies the approved part of a growing file and says so, but refuses a shorter one', async () => {
    const target = path.join(dir, 'app.log');
    await fs.writeFile(target, 'line 1\n');
    const stat = await manager.statFile('web-01', target, limits);
    await fs.appendFile(target, 'line 2\n');
    let received = '';
    const write = async (chunk: Buffer): Promise<void> => void (received += chunk.toString());
    expect(await manager.downloadFile('web-01', target, stat, write, limits)).toEqual({ changed: true });
    expect(received).toBe('line 1\n');
    await fs.writeFile(target, '');
    await expect(manager.downloadFile('web-01', target, stat, write, limits)).rejects.toThrow('became shorter');
  });
});
