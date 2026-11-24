import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverPrivateKeys, nextKeyPath } from '../../../src/ssh/keys.js';

const tempDirs: string[] = [];

async function tempSshDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-keys-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('SSH private key discovery', () => {
  it('finds private keys and ignores public, config, and noise files', async () => {
    const dir = await tempSshDir();
    await fs.writeFile(
      path.join(dir, 'id_ed25519'),
      '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n',
    );
    await fs.writeFile(
      path.join(dir, 'id_rsa'),
      '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n',
    );
    await fs.writeFile(
      path.join(dir, 'work.pem'),
      '-----BEGIN EC PRIVATE KEY-----\nabc\n-----END EC PRIVATE KEY-----\n',
    );
    await fs.writeFile(path.join(dir, 'id_rsa.pub'), 'ssh-rsa AAAA');
    await fs.writeFile(path.join(dir, 'id_ed25519-cert.pub'), 'ssh-ed25519-cert-v01 AAAA');
    await fs.writeFile(path.join(dir, 'config'), 'Host *\n  IdentityFile ~/.ssh/id_ed25519\n');
    await fs.writeFile(path.join(dir, 'known_hosts'), 'example ssh-ed25519 AAAA');
    await fs.writeFile(path.join(dir, 'authorized_keys'), 'ssh-ed25519 AAAA');
    await fs.writeFile(path.join(dir, 'notes.txt'), 'not a key');

    const keys = await discoverPrivateKeys(dir);

    expect(keys.map((file) => path.basename(file))).toEqual([
      'id_ed25519',
      'id_rsa',
      'work.pem',
    ]);
  });

  it('returns an empty list when the SSH directory does not exist', async () => {
    expect(await discoverPrivateKeys(path.join(os.tmpdir(), 'opsh-no-such-dir'))).toEqual([]);
  });
});

describe('key path cycling', () => {
  it('wraps in both directions', () => {
    const options = ['id_ed25519', 'id_rsa', 'work.pem'];
    expect(nextKeyPath(options, 'id_ed25519', 1)).toBe('id_rsa');
    expect(nextKeyPath(options, 'work.pem', 1)).toBe('id_ed25519');
    expect(nextKeyPath(options, 'id_ed25519', -1)).toBe('work.pem');
  });

  it('starts from the first option for a custom path', () => {
    expect(nextKeyPath(['a', 'b'], '~/custom', 1)).toBe('b');
    expect(nextKeyPath([], 'a', 1)).toBeUndefined();
  });
});
