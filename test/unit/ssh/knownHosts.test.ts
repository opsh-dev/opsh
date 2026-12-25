import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { KnownHosts, keyTypeFromBlob, parseKnownHosts } from '../../../src/ssh/knownHosts.js';

function fakeKey(label: string): Buffer {
  const type = Buffer.from('ssh-ed25519');
  const body = Buffer.from(label);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(type.length);
  return Buffer.concat([length, type, body]);
}

describe('known_hosts verification', () => {
  it('parses entries and extracts key types', () => {
    const key = fakeKey('one');
    const entries = parseKnownHosts(
      `# comment\nweb-01,web-02 ${keyTypeFromBlob(key)} ${key.toString('base64')}\n@revoked old ${keyTypeFromBlob(key)} ${key.toString('base64')}\n`,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]?.patterns).toEqual(['web-01', 'web-02']);
    expect(entries[0]?.key.equals(key)).toBe(true);
    expect(entries[1]?.revoked).toBe(true);
    expect(keyTypeFromBlob(key)).toBe('ssh-ed25519');
  });

  it('matches, mismatches, and reports unknown keys', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-known-'));
    const file = path.join(dir, 'known_hosts');
    const key = fakeKey('good');
    const other = fakeKey('bad');
    await fs.writeFile(file, `[web-01]:2222 ssh-ed25519 ${key.toString('base64')}\n`);
    const known = new KnownHosts(file, 'strict');
    expect((await known.verify('web-01', 2222, key)).status).toBe('match');
    const mismatch = await known.verify('web-01', 2222, other);
    expect(mismatch.status).toBe('mismatch');
    expect(mismatch.message).toContain('HOST KEY MISMATCH');
    expect((await known.verify('other', 2222, key)).status).toBe('unknown');
  });

  it('matches wildcard entries and avoids negated matches', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-known-'));
    const file = path.join(dir, 'known_hosts');
    const key = fakeKey('wild');
    await fs.writeFile(file, `*.example.com,!bad.example.com ssh-ed25519 ${key.toString('base64')}\n`);
    const known = new KnownHosts(file, 'strict');
    expect((await known.verify('web.example.com', 22, key)).status).toBe('match');
    expect((await known.verify('bad.example.com', 22, key)).status).toBe('unknown');
  });

  it('can trust a first-seen key for accept-new without weakening mismatch checks', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-known-'));
    const file = path.join(dir, 'known_hosts');
    const key = fakeKey('new');
    const other = fakeKey('other');
    const known = new KnownHosts(file, 'accept-new');
    expect((await known.verify('fresh', 2222, key)).status).toBe('unknown');
    await known.trust('fresh', 2222, key);
    expect((await known.verify('fresh', 2222, key)).status).toBe('match');
    expect((await known.verify('fresh', 2222, other)).status).toBe('mismatch');
  });

  it.each(['strict', 'accept-new'] as const)('refuses a revoked key that is also trusted (%s)', async (policy) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-known-'));
    const file = path.join(dir, 'known_hosts');
    const revoked = fakeKey('leaked');
    const good = fakeKey('good');
    await fs.writeFile(
      file,
      [
        `web-01 ssh-ed25519 ${revoked.toString('base64')}`,
        `web-01 ssh-ed25519 ${good.toString('base64')}`,
        `@revoked * ssh-ed25519 ${revoked.toString('base64')}`,
        '',
      ].join('\n'),
    );
    const known = new KnownHosts(file, policy);
    const result = await known.verify('web-01', 22, revoked);
    expect(result.status).toBe('revoked');
    expect(result.message).toContain('REVOKED HOST KEY');
    expect((await known.verify('unlisted', 22, revoked)).status).toBe('revoked');
    // The ban covers that key only.
    expect((await known.verify('web-01', 22, good)).status).toBe('match');
    expect((await known.verify('unlisted', 22, good)).status).toBe('unknown');
  });

  it('uses keys added or removed while running', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-known-'));
    const file = path.join(dir, 'known_hosts');
    const key = fakeKey('added');
    const known = new KnownHosts(file, 'strict');
    expect((await known.verify('web-01', 22, key)).status).toBe('unknown');
    await fs.writeFile(file, `web-01 ssh-ed25519 ${key.toString('base64')}\n`);
    expect((await known.verify('web-01', 22, key)).status).toBe('match');
    await fs.appendFile(file, `@revoked * ssh-ed25519 ${key.toString('base64')}\n`);
    expect((await known.verify('web-01', 22, key)).status).toBe('revoked');
    await fs.rm(file);
    expect((await known.verify('web-01', 22, key)).status).toBe('unknown');
  });
});
