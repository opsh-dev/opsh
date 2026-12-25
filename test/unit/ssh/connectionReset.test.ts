import net, { type AddressInfo } from 'node:net';
import ssh2 from 'ssh2';
import { expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { KnownHosts } from '../../../src/ssh/knownHosts.js';
import { ConnectionManager } from '../../../src/ssh/manager.js';

it('reconnects instead of crashing when an open connection is reset', async () => {
  const sockets: net.Socket[] = [];
  const sshServer = new ssh2.Server(
    { hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] },
    (connection) => {
      connection.on('error', () => undefined);
      connection.on('authentication', (context) => context.accept());
    },
  );
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => undefined);
    sshServer.injectSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const manager = new ConnectionManager({
    hosts: [
      {
        name: 'web',
        address: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        user: 'ops',
        auth: { type: 'password' },
        tags: [],
      },
    ],
    app: {
      ...DEFAULT_CONFIG.app,
      reconnect: { enabled: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 3 },
    },
    ssh: DEFAULT_CONFIG.ssh,
    prompts: { password: async () => 'x', passphrase: async () => '', challenge: async () => '' },
    knownHosts: { keyTypes: async () => [], verify: async () => ({ status: 'match' }) } as unknown as KnownHosts,
  });
  try {
    await manager.connect('web');
    sockets[0]!.resetAndDestroy();
    await vi.waitFor(
      () => {
        expect(sockets).toHaveLength(2);
        expect(manager.status('web')).toBe('connected');
      },
      { timeout: 3_000 },
    );
  } finally {
    await manager.shutdown();
    sockets.forEach((socket) => socket.destroy());
    server.close();
  }
});
