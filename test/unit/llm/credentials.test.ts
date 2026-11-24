import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authPath } from '../../../src/util/paths.js';
import {
  credentialFor,
  credentialSource,
  deleteCredential,
  loadCredentials,
  parseCredentials,
  resetCredentialCacheForTests,
  storeCredential,
} from '../../../src/llm/credentials.js';

const KEY_ENV = 'OPSH_TEST_MODEL_KEY';
let previousDataHome: string | undefined;
let root: string;

beforeEach(async () => {
  previousDataHome = process.env.XDG_DATA_HOME;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-credentials-'));
  process.env.XDG_DATA_HOME = root;
  delete process.env[KEY_ENV];
  resetCredentialCacheForTests();
});

afterEach(async () => {
  delete process.env[KEY_ENV];
  resetCredentialCacheForTests();
  if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = previousDataHome;
  await fs.rm(root, { recursive: true, force: true });
});

describe('credential store', () => {
  it('accepts the versioned format and a bare environment map', () => {
    expect(parseCredentials({ version: 1, keys: { A_KEY: 'secret', bad: 1, 'bad-name': 'x' } })).toEqual({
      A_KEY: 'secret',
    });
    expect(parseCredentials({ B_KEY: 'secret', EMPTY: '' })).toEqual({ B_KEY: 'secret' });
    expect(parseCredentials(null)).toEqual({});
  });

  it('stores a key with mode 0600 and reloads it', async () => {
    await storeCredential(KEY_ENV, 'stored-secret');
    expect(credentialFor(KEY_ENV)).toBe('stored-secret');
    expect(credentialSource(KEY_ENV)).toBe('stored');

    const mode = (await fs.stat(authPath())).mode & 0o777;
    expect(mode).toBe(0o600);

    resetCredentialCacheForTests();
    expect(credentialFor(KEY_ENV)).toBeUndefined();
    await loadCredentials();
    expect(credentialFor(KEY_ENV)).toBe('stored-secret');
    expect(credentialSource(KEY_ENV)).toBe('stored');
  });

  it('prefers environment variables over stored keys', async () => {
    await storeCredential(KEY_ENV, 'stored-secret');
    process.env[KEY_ENV] = 'environment-secret';
    expect(credentialFor(KEY_ENV)).toBe('environment-secret');
    expect(credentialSource(KEY_ENV)).toBe('env');
  });

  it('rejects empty keys and invalid names', async () => {
    await expect(storeCredential(KEY_ENV, '   ')).rejects.toThrow(/empty/);
    await expect(storeCredential('not-a-name', 'secret')).rejects.toThrow(/invalid credential name/);
  });

  it('removes a stored key without touching environment variables', async () => {
    expect(await deleteCredential(KEY_ENV)).toBe(false);
    await storeCredential(KEY_ENV, 'stored-secret');
    expect(await deleteCredential(KEY_ENV)).toBe(true);
    expect(credentialFor(KEY_ENV)).toBeUndefined();
    expect(credentialSource(KEY_ENV)).toBeUndefined();

    resetCredentialCacheForTests();
    await loadCredentials();
    expect(credentialFor(KEY_ENV)).toBeUndefined();

    process.env[KEY_ENV] = 'environment-secret';
    await storeCredential(KEY_ENV, 'stored-secret');
    expect(await deleteCredential(KEY_ENV)).toBe(true);
    expect(credentialFor(KEY_ENV)).toBe('environment-secret');
    expect(credentialSource(KEY_ENV)).toBe('env');
  });
});
