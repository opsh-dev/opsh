import type { SFTPWrapper } from 'ssh2';
import { describe, expect, it } from 'vitest';
import { SftpTransfers } from '../../../src/ssh/sftpTransfer.js';

const CHUNK = 32 * 1024;
const SIZE = 100 * CHUNK;

/** A server that answers later and counts the reads it has not answered yet. */
function slowServer() {
  const reads = { now: 0, most: 0 };
  const stats = { size: SIZE, mtime: 1, isFile: () => true };
  const later = (answer: () => void): void => void setTimeout(answer, 1);
  const sftp = {
    open: (_path: string, _flags: string, done: (error: undefined, handle: Buffer) => void) =>
      later(() => done(undefined, Buffer.alloc(4))),
    fstat: (_handle: Buffer, done: (error: undefined, found: typeof stats) => void) => later(() => done(undefined, stats)),
    close: (_handle: Buffer, done: () => void) => later(done),
    read: (
      _handle: Buffer, _buffer: Buffer, _offset: number, length: number, _position: number,
      done: (error: undefined, bytes: number) => void,
    ) => {
      reads.most = Math.max(reads.most, ++reads.now);
      later(() => {
        reads.now--;
        done(undefined, length);
      });
    },
  } as unknown as SFTPWrapper;
  return { reads, transfers: new SftpTransfers(sftp, (path) => path, true, { idleTimeoutMs: 5_000 }) };
}

describe('SFTP requests in flight', () => {
  const copy = (transfers: SftpTransfers, name: string) =>
    transfers.download(name, { size: SIZE, mtimeMs: 1000 }, async () => undefined);

  it('uses the whole window for one file', async () => {
    const { reads, transfers } = slowServer();
    await copy(transfers, 'a');
    expect(reads.most).toBe(64);
  });

  it('shares the window between files copied side by side', async () => {
    const { reads, transfers } = slowServer();
    await Promise.all(Array.from({ length: transfers.filesAtOnce }, (_, index) => copy(transfers, `f${index}`)));
    expect(reads.most).toBeGreaterThanOrEqual(transfers.filesAtOnce);
    expect(reads.most).toBeLessThanOrEqual(64 + transfers.filesAtOnce);
  });
});
