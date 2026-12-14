import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireDaemonLock,
  clearRegistration,
  daemonLockPath,
  ensurePrivateDir,
  readRegistration,
  registrationPath,
  writeRegistration,
} from '../../../src/protocol/endpoint.js';
import { CLIENT_HEADERS, isMethod, parseClientIdentity, parseParams } from '../../../src/protocol/schema.js';
import { SseDecoder, SseError, encodeSse } from '../../../src/protocol/sse.js';
import { PROTOCOL_VERSION, type DaemonRegistration } from '../../../src/protocol/types.js';

describe('server-sent events', () => {
  it('encodes an event with an id and data', () => {
    expect(encodeSse({ event: 'event', id: '3', data: { seq: 3 } })).toBe(
      'id: 3\nevent: event\ndata: {"seq":3}\n\n',
    );
  });

  it('splits frames across arbitrary chunk boundaries', () => {
    const decoder = new SseDecoder();
    const text =
      encodeSse({ event: 'event', id: '1', data: { a: 1 } }) +
      ': comment\n\n' +
      encodeSse({ event: 'notice', data: { text: 'hi' } });
    const values = [];
    for (let i = 0; i < text.length; i += 3) values.push(...decoder.push(text.slice(i, i + 3)));
    expect(values).toEqual([
      { event: 'event', id: '1', data: { a: 1 } },
      { event: 'notice', data: { text: 'hi' } },
    ]);
  });

  it('joins multiple data lines and accepts CRLF', () => {
    const decoder = new SseDecoder();
    expect(decoder.push('event: notice\r\ndata: {"text":\r\ndata: "hi"}\r\n\r\n')).toEqual([
      { event: 'notice', data: { text: 'hi' } },
    ]);
  });

  it('rejects invalid JSON and oversized frames', () => {
    expect(() => new SseDecoder().push('event: event\ndata: nope\n\n')).toThrow(SseError);
    const small = new SseDecoder(8);
    expect(() => small.push('data: 123456789\n\n')).toThrow(/larger than/);
  });
});

describe('protocol schema', () => {
  it('parses a client identity from headers', () => {
    const identity = parseClientIdentity({
      [CLIENT_HEADERS.id]: 'cl_123',
      [CLIENT_HEADERS.kind]: 'tui',
      [CLIENT_HEADERS.pid]: '42',
      [CLIENT_HEADERS.version]: '1.0.0',
    });
    expect(identity).toEqual({ id: 'cl_123', kind: 'tui', pid: 42, version: '1.0.0' });
    expect(() =>
      parseClientIdentity({
        [CLIENT_HEADERS.id]: 'bad id',
        [CLIENT_HEADERS.kind]: 'tui',
        [CLIENT_HEADERS.pid]: '42',
        [CLIENT_HEADERS.version]: '1.0.0',
      }),
    ).toThrow(/invalid client identity/);
  });

  it('knows only declared methods', () => {
    expect(isMethod('run.start')).toBe(true);
    expect(isMethod('toString')).toBe(false);
    expect(isMethod('run.exec')).toBe(false);
  });

  it('requires absolute directories and strict parameters', () => {
    expect(parseParams('hosts.watch', { cwd: '/srv' })).toEqual({ cwd: '/srv' });
    expect(() => parseParams('hosts.watch', { cwd: 'relative/dir' })).toThrow(/absolute/);
    expect(() => parseParams('run.cancel', { runId: 'r', force: true })).toThrow(/run.cancel/);
  });

  it('validates run requests', () => {
    const base = {
      kind: 'direct',
      command: 'uptime',
      cwd: '/srv',
      targetExpression: 'web',
      targetHosts: ['web1'],
      mode: 'build',
      approvals: { kind: 'interactive' },
    };
    expect(parseParams('run.start', base)).toMatchObject({ kind: 'direct', command: 'uptime' });
    expect(() => parseParams('run.start', { ...base, mode: 'yolo' })).toThrow();
    expect(() => parseParams('run.start', { ...base, approvals: { kind: 'auto' } })).toThrow();
  });

  it('accepts only well-formed interaction replies', () => {
    expect(
      parseParams('interaction.reply', { interactionId: 'i', reply: { kind: 'approval', decision: { approved: true } } }),
    ).toBeTruthy();
    expect(() => parseParams('interaction.reply', { interactionId: 'i', reply: { kind: 'approve-all' } })).toThrow();
  });
});

describe('daemon registration and lock', () => {
  let home: string;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-endpoint-'));
    vi.stubEnv('XDG_DATA_HOME', path.join(home, 'data'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  });

  const registration = (pid: number): DaemonRegistration => ({
    protocol: PROTOCOL_VERSION,
    version: '0.0.0',
    pid,
    url: 'http://127.0.0.1:41234',
    password: 'x'.repeat(64),
    startedAt: new Date().toISOString(),
  });

  it.skipIf(process.platform === 'win32')('writes a private registration and reads it back', async () => {
    const written = registration(process.pid);
    await writeRegistration(written);
    expect(await readRegistration()).toEqual(written);
    const file = await fs.stat(registrationPath());
    const dir = await fs.stat(path.dirname(registrationPath()));
    expect(file.mode & 0o777).toBe(0o600);
    expect(dir.mode & 0o777).toBe(0o700);
  });

  it('ignores a malformed registration', async () => {
    await ensurePrivateDir(path.dirname(registrationPath()));
    await fs.writeFile(registrationPath(), JSON.stringify({ ...registration(1), password: 'short' }));
    expect(await readRegistration()).toBeUndefined();
  });

  it('clears only its own registration', async () => {
    await writeRegistration(registration(process.pid));
    await clearRegistration(process.pid + 1);
    expect(await readRegistration()).toBeDefined();
    await clearRegistration(process.pid);
    expect(await readRegistration()).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('tightens a loose daemon directory and refuses a link', async () => {
    const dir = path.join(home, 'loose');
    await fs.mkdir(dir, { mode: 0o755 });
    await fs.chmod(dir, 0o755);
    await ensurePrivateDir(dir);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
    const link = path.join(home, 'link');
    await fs.symlink(dir, link);
    await expect(ensurePrivateDir(link)).rejects.toThrow(/not a link/);
  });

  it('holds one daemon lock at a time and clears a stale one', async () => {
    const release = await acquireDaemonLock();
    await expect(acquireDaemonLock()).rejects.toThrow(/already running or starting/);
    await release();
    await expect(fs.stat(daemonLockPath())).rejects.toThrow();

    await fs.writeFile(daemonLockPath(), JSON.stringify({ pid: 999_999_999, at: 0 }));
    const again = await acquireDaemonLock();
    await again();
  });
});
