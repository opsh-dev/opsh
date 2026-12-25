import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { HostConfig } from '../../../src/config/types.js';
import type { SshSecretPrompts } from '../../../src/ssh/connection.js';
import { ConnectionManager } from '../../../src/ssh/manager.js';

const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A server that accepts only the password "good", and a manager with fast reconnects. */
async function setup(prompts: Partial<SshSecretPrompts>, hosts: Array<Partial<HostConfig>> = [{}]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-credentials-'));
  const server = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (connection) => {
    connection.on('error', () => undefined);
    connection.on('authentication', (context) => {
      if (context.method === 'password' && context.password === 'good') context.accept();
      else context.reject(['password']);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const manager = new ConnectionManager({
    hosts: hosts.map((host) => ({
      name: 'web',
      address: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      user: 'ops',
      auth: { type: 'password' },
      tags: [],
      ...host,
    })),
    app: {
      ...DEFAULT_CONFIG.app,
      reconnect: { enabled: true, initialDelayMs: 10, maxDelayMs: 10, maxAttempts: 3 },
    },
    ssh: {
      ...DEFAULT_CONFIG.ssh,
      knownHostsFile: path.join(dir, 'known_hosts'),
      hostKeyPolicy: 'accept-new',
    },
    prompts: {
      password: async () => 'good',
      passphrase: async () => '',
      challenge: async () => '',
      ...prompts,
    },
  });
  cleanups.push(
    () => fs.rm(dir, { recursive: true, force: true }),
    () => server.close(),
    () => manager.shutdown(),
  );
  return { manager, dir };
}

/** Long enough for several reconnect attempts. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

describe('SSH credentials', () => {
  it('reports a login failure, not a host key error, on the first accept-new connection', async () => {
    const { manager } = await setup({ password: async () => 'bad' });
    await manager.connect('web');
    expect(manager.status('web')).toBe('auth-failed');
    expect(manager.error('web')).toContain('authentication failed for web');
  });

  it.each(['password', 'keyboard-interactive'] as const)('asks once when a %s prompt is cancelled', async (type) => {
    const password = vi.fn(async () => {
      throw new Error('opsh: SSH authentication for web was cancelled');
    });
    const { manager } = await setup({ password }, [{ auth: { type } }]);
    await manager.connect('web');
    await settle();
    expect(password).toHaveBeenCalledTimes(1);
    expect(manager.status('web')).toBe('auth-failed');
    expect(manager.error('web')).toContain('was cancelled');
    // Connecting again by hand still asks.
    await manager.connect('web');
    expect(password).toHaveBeenCalledTimes(2);
  });

  it('forgets a rejected jump host password and keeps the accepted ones', async () => {
    const answers: Record<string, string[]> = { jump: ['bad', 'good'], web: ['good'] };
    const password = vi.fn(async (host: string) => answers[host]!.shift()!);
    const { manager } = await setup({ password }, [{ name: 'jump' }, { proxyJump: 'jump' }]);
    await manager.connect('web');
    expect(manager.status('web')).toBe('auth-failed');
    expect(manager.error('web')).toContain('authentication failed for jump');
    // This server does not forward ports, so stop at the jump host itself.
    await manager.connect('jump');
    expect(manager.status('jump')).toBe('connected');
    expect(password.mock.calls.map(([host]) => host)).toEqual(['jump', 'jump']);
    await manager.reconnect('jump');
    expect(password).toHaveBeenCalledTimes(2);
  });

  it('asks again after a wrong key passphrase, without retrying it', async () => {
    const passphrase = vi.fn(async () => 'wrong');
    const { manager, dir } = await setup({ passphrase }, [{ auth: { type: 'key', keyPath: '' } }]);
    const keyPath = path.join(dir, 'id');
    await fs.writeFile(
      keyPath,
      ssh2.utils.generateKeyPairSync('ed25519', { cipher: 'aes256-ctr', passphrase: 'right', rounds: 4 }).private,
    );
    manager.getHost('web')!.auth = { type: 'key', keyPath };
    await manager.connect('web');
    await settle();
    expect(manager.status('web')).toBe('auth-failed');
    expect(manager.error('web')).toContain('wrong passphrase');
    expect(passphrase).toHaveBeenCalledTimes(1);
    await manager.connect('web');
    expect(passphrase).toHaveBeenCalledTimes(2);
  });

  describe('cancelling a login', () => {
    /** A password prompt that stays open until it is answered or withdrawn. */
    function openPrompt() {
      const signals: AbortSignal[] = [];
      const answers: Array<(value: string) => void> = [];
      const password = vi.fn((_host: string, _label: string, signal?: AbortSignal) => {
        signals.push(signal!);
        return new Promise<string>((resolve) => answers.push(resolve));
      });
      return { password, signals, answers };
    }

    it('withdraws the prompt on disconnect and can connect again at once', async () => {
      const prompt = openPrompt();
      const { manager } = await setup({ password: prompt.password });
      const first = manager.connect('web');
      await vi.waitFor(() => expect(prompt.signals).toHaveLength(1));
      const second = manager.reconnect('web');
      expect(prompt.signals[0]!.aborted).toBe(true);
      await first;
      await vi.waitFor(() => expect(prompt.signals).toHaveLength(2));
      prompt.answers[1]!('good');
      await second;
      expect(manager.status('web')).toBe('connected');
    });

    it('withdraws the prompt when the only waiting task stops', async () => {
      const prompt = openPrompt();
      const { manager } = await setup({ password: prompt.password });
      const task = new AbortController();
      const outcome = expect(manager.connect('web', task.signal)).rejects.toThrow('connection cancelled');
      await vi.waitFor(() => expect(prompt.signals).toHaveLength(1));
      task.abort();
      await outcome;
      expect(prompt.signals[0]!.aborted).toBe(true);
      await settle();
      expect(manager.status('web')).toBe('disconnected');
      expect(prompt.password).toHaveBeenCalledTimes(1);
    });

    it('keeps the login while another task waits for it', async () => {
      const prompt = openPrompt();
      const { manager } = await setup({ password: prompt.password });
      const stopped = new AbortController();
      const outcome = expect(manager.connect('web', stopped.signal)).rejects.toThrow('connection cancelled');
      const other = manager.connect('web', new AbortController().signal);
      await vi.waitFor(() => expect(prompt.signals).toHaveLength(1));
      stopped.abort();
      await outcome;
      expect(prompt.signals[0]!.aborted).toBe(false);
      prompt.answers[0]!('good');
      await other;
      expect(manager.status('web')).toBe('connected');
    });

    it('keeps an open connection when a finished task aborts', async () => {
      const { manager } = await setup({});
      const task = new AbortController();
      await manager.connect('web', task.signal);
      task.abort();
      await settle();
      expect(manager.status('web')).toBe('connected');
    });
  });
});
