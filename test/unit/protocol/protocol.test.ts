import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrameDecoder, FrameError, encodeFrame } from '../../../src/protocol/framing.js';
import {
  clearRegistration,
  defaultEndpoint,
  ensurePrivateDir,
  readRegistration,
  registrationPath,
  writeRegistration,
} from '../../../src/protocol/endpoint.js';
import { clientLabel, isMethod, parseHello, parseParams } from '../../../src/protocol/schema.js';
import { PROTOCOL_VERSION, type DaemonRegistration } from '../../../src/protocol/types.js';

describe('frame decoder', () => {
  it('splits values across arbitrary chunk boundaries', () => {
    const decoder = new FrameDecoder();
    const bytes = Buffer.from(encodeFrame({ a: 1 }) + encodeFrame({ b: 'ü' }) + encodeFrame([3]));
    const values: unknown[] = [];
    for (let i = 0; i < bytes.length; i += 3) values.push(...decoder.push(bytes.subarray(i, i + 3)));
    expect(values).toEqual([{ a: 1 }, { b: 'ü' }, [3]]);
  });

  it('skips blank lines', () => {
    expect(new FrameDecoder().push(Buffer.from('\n\n{"x":1}\n'))).toEqual([{ x: 1 }]);
  });

  it('rejects frames over the limit, even before the newline arrives', () => {
    const decoder = new FrameDecoder(8);
    expect(() => decoder.push(Buffer.from('"0123456789"\n'))).toThrow(FrameError);
    const partial = new FrameDecoder(8);
    partial.push(Buffer.from('"0123'));
    expect(() => partial.push(Buffer.from('456789'))).toThrow(FrameError);
  });

  it('rejects invalid JSON', () => {
    expect(() => new FrameDecoder().push(Buffer.from('{nope\n'))).toThrow(/not valid JSON/);
  });
});

describe('protocol schema', () => {
  const hello = {
    type: 'hello',
    protocol: PROTOCOL_VERSION,
    token: 't',
    client: { kind: 'tui', pid: 42, version: '1.0.0' },
  };

  it('parses a hello and labels the client', () => {
    const parsed = parseHello(hello);
    expect(clientLabel(parsed.client)).toBe('tui pid 42');
    expect(() => parseHello({ ...hello, extra: true })).toThrow();
    expect(() => parseHello({ ...hello, client: { ...hello.client, kind: 'root' } })).toThrow();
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

describe('daemon endpoint files', () => {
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
    endpoint: defaultEndpoint(),
    token: 'x'.repeat(64),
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
    await fs.writeFile(registrationPath(), JSON.stringify({ ...registration(1), token: 'short' }));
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

  it('keeps socket paths short and uses a named pipe on Windows', () => {
    vi.stubEnv('XDG_DATA_HOME', path.join(home, 'x'.repeat(120)));
    const endpoint = defaultEndpoint('linux');
    expect(Buffer.byteLength(endpoint)).toBeLessThanOrEqual(108);
    expect(defaultEndpoint('win32')).toMatch(/^\\\\\.\\pipe\\opsh-[0-9a-f]{16}$/);
  });
});
