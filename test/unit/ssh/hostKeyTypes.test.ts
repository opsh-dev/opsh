import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import { ConnectionManager } from '../../../src/ssh/manager.js';

const { generateKeyPairSync } = ssh2.utils;
const keys = {
  ed25519: generateKeyPairSync('ed25519'),
  ecdsa: generateKeyPairSync('ecdsa', { bits: 256 }),
  rsa: generateKeyPairSync('rsa', { bits: 2048 }),
};
type KeyName = keyof typeof keys;
const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Connect to a server holding `server` keys with only `known` keys in known_hosts. */
async function connect(server: KeyName[], known: KeyName[], replaced = false): Promise<ConnectionManager> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-key-types-'));
  const sshServer = new ssh2.Server({ hostKeys: server.map((name) => keys[name].private) }, (connection) => {
    connection.on('error', () => undefined);
    connection.on('authentication', (context) => context.accept());
  });
  await new Promise<void>((resolve) => sshServer.listen(0, '127.0.0.1', resolve));
  const { port } = sshServer.address() as AddressInfo;
  const knownHostsFile = path.join(dir, 'known_hosts');
  const publicKey = (name: KeyName): string =>
    (replaced && name === 'ecdsa' ? generateKeyPairSync('ecdsa', { bits: 256 }) : keys[name]).public;
  await fs.writeFile(knownHostsFile, known.map((name) => `[127.0.0.1]:${port} ${publicKey(name)}\n`).join(''));
  const manager = new ConnectionManager({
    hosts: [{ name: 'web', address: '127.0.0.1', port, user: 'ops', auth: { type: 'password' }, tags: [] }],
    app: DEFAULT_CONFIG.app,
    ssh: { ...DEFAULT_CONFIG.ssh, knownHostsFile, hostKeyPolicy: 'strict' },
    prompts: { password: async () => 'x', passphrase: async () => '', challenge: async () => '' },
  });
  cleanups.push(
    () => fs.rm(dir, { recursive: true, force: true }),
    () => sshServer.close(),
    () => manager.shutdown(),
  );
  await manager.connect('web');
  return manager;
}

describe('host key types', () => {
  it.each<KeyName>(['ed25519', 'ecdsa', 'rsa'])('asks for the known %s key when the server has several', async (known) => {
    const manager = await connect(['ed25519', 'ecdsa', 'rsa'], [known]);
    expect(manager.status('web')).toBe('connected');
  });

  it('refuses a changed key of the known type', async () => {
    const manager = await connect(['ed25519', 'ecdsa'], ['ecdsa'], true);
    expect(manager.status('web')).toBe('error');
    expect(manager.error('web')).toContain('HOST KEY MISMATCH');
  });

  it('refuses a server that no longer has the known key type', async () => {
    const manager = await connect(['ed25519'], ['ecdsa']);
    expect(manager.status('web')).toBe('error');
    expect(manager.error('web')).toContain('HOST KEY MISMATCH');
  });

  it('still refuses an unknown host in strict mode', async () => {
    const manager = await connect(['ed25519', 'ecdsa'], []);
    expect(manager.status('web')).toBe('error');
    expect(manager.error('web')).toContain('is not in');
  });
});
