import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ssh2, { type AuthContext, type Connection, type Prompt } from 'ssh2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { AuthMethod } from '../../../src/config/types.js';
import type { KnownHosts } from '../../../src/ssh/knownHosts.js';
import { ConnectionManager } from '../../../src/ssh/manager.js';

const hostKey = ssh2.utils.generateKeyPairSync('ed25519').private;
const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: {
  auth: AuthMethod;
  onAuth: (context: AuthContext) => void;
  challenge?: (host: string, question: string, signal?: AbortSignal) => Promise<string>;
  connectTimeoutMs?: number;
}) {
  const connections: Connection[] = [];
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (connection) => {
    connections.push(connection);
    connection.on('error', () => undefined);
    connection.on('authentication', options.onAuth);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const password = vi.fn(async () => 'hunter2');
  const challenge = vi.fn(options.challenge ?? (async () => '123456'));
  const manager = new ConnectionManager({
    hosts: [
      {
        name: 'web',
        address: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        user: 'ops',
        auth: options.auth,
        tags: [],
      },
    ],
    app: { ...DEFAULT_CONFIG.app, reconnect: { ...DEFAULT_CONFIG.app.reconnect, enabled: false } },
    ssh: { ...DEFAULT_CONFIG.ssh, connectTimeoutMs: options.connectTimeoutMs ?? 5_000 },
    prompts: { password, passphrase: async () => '', challenge },
    knownHosts: { keyTypes: async () => [], verify: async () => ({ status: 'match' }) } as unknown as KnownHosts,
  });
  cleanups.push(
    () => server.close(),
    () => connections.forEach((connection) => connection.end()),
    () => manager.shutdown(),
  );
  return { manager, password, challenge, connections };
}

/** Accept only keyboard-interactive, with one round of questions. */
function questions(prompts: Prompt[], expected: string[], seen: string[][] = []) {
  return (context: AuthContext): void => {
    if (context.method !== 'keyboard-interactive') return context.reject(['keyboard-interactive']);
    context.prompt(prompts, 'Corp login', 'Use your phone', (answers) => {
      seen.push(answers);
      if (answers.join() === expected.join()) context.accept();
      else context.reject();
    });
  };
}

async function keyAuth(): Promise<AuthMethod> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-login-key-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const keyPath = path.join(dir, 'id');
  await fs.writeFile(keyPath, ssh2.utils.generateKeyPairSync('ed25519').private);
  return { type: 'key', keyPath };
}

/** A real ssh-agent holding one new key, exposed through SSH_AUTH_SOCK. */
async function agentAuth(): Promise<AuthMethod> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-agent-'));
  const socket = path.join(dir, 'agent.sock');
  const keyPath = path.join(dir, 'id');
  const agent = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' });
  cleanups.push(async () => {
    vi.unstubAllEnvs();
    agent.kill();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 3_000 });
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath]);
  execFileSync('ssh-add', ['-q', keyPath], { env: { ...process.env, SSH_AUTH_SOCK: socket }, stdio: 'ignore' });
  vi.stubEnv('SSH_AUTH_SOCK', socket);
  return { type: 'agent' };
}

const agentAvailable = ['ssh-agent', 'ssh-add', 'ssh-keygen'].every((name) => existsSync(`/usr/bin/${name}`));

/** Require the key first, then one round of questions. */
function keyThenQuestions(prompts: Prompt[], expected: string[]) {
  let keyAccepted = false;
  return (context: AuthContext): void => {
    if (context.method === 'publickey') {
      if (!context.signature) return context.accept();
      keyAccepted = true;
      return context.reject(['keyboard-interactive'], true);
    }
    if (context.method === 'keyboard-interactive' && keyAccepted) return questions(prompts, expected)(context);
    context.reject(['publickey']);
  };
}

const PASSWORD = { prompt: 'Password: ', echo: false };
const CODE = { prompt: 'Verification code: ', echo: false };

describe('login questions', () => {
  it('sends the password to the password question and asks the operator for the code', async () => {
    const { manager, password, challenge } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([PASSWORD, CODE], ['hunter2', '123456']),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('connected');
    expect(password).toHaveBeenCalledTimes(1);
    expect(challenge).toHaveBeenCalledTimes(1);
    expect(challenge.mock.calls[0]!.slice(0, 2)).toEqual([
      'web',
      'Corp login\nUse your phone\nVerification code:',
    ]);
  });

  it('never sends the password as a one-time password, and never caches a code', async () => {
    const seen: string[][] = [];
    const { manager, password, challenge } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([{ prompt: 'One-time password: ', echo: false }], ['123456'], seen),
    });
    await manager.connect('web');
    await manager.reconnect('web');
    expect(manager.status('web')).toBe('connected');
    expect(seen).toEqual([['123456'], ['123456']]);
    expect(challenge).toHaveBeenCalledTimes(2);
    expect(password).toHaveBeenCalledTimes(1);
  });

  it('bounds a long question so the input stays visible', async () => {
    const { manager, challenge } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([{ prompt: `${'line\n'.repeat(100)}${'x'.repeat(900)}\nCode: `, echo: false }], ['123456']),
    });
    await manager.connect('web');
    const question = challenge.mock.calls[0]![1];
    expect(question.length).toBeLessThanOrEqual(500);
    expect(question.split('\n').length).toBeLessThanOrEqual(10);
    expect(question.endsWith('Code:')).toBe(true);
  });

  it('asks the operator when the server repeats the password question', async () => {
    const { manager, challenge } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([PASSWORD, PASSWORD], ['hunter2', '123456']),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('connected');
    expect(challenge).toHaveBeenCalledTimes(1);
  });

  it('answers a second factor after the key is accepted', async () => {
    const { manager, password, challenge } = await setup({
      auth: await keyAuth(),
      onAuth: keyThenQuestions([CODE], ['123456']),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('connected');
    expect(password).not.toHaveBeenCalled();
    expect(challenge).toHaveBeenCalledTimes(1);
  });

  it('does not ask anything when the key is rejected', async () => {
    const { manager, challenge } = await setup({
      auth: await keyAuth(),
      onAuth: questions([PASSWORD], ['x']),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('auth-failed');
    expect(challenge).not.toHaveBeenCalled();
  });

  it.skipIf(!agentAvailable)('answers a second factor after an agent key is accepted', async () => {
    const { manager, challenge } = await setup({
      auth: await agentAuth(),
      onAuth: keyThenQuestions([CODE], ['123456']),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('connected');
    expect(challenge).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!agentAvailable)('does not ask for a password when the agent keys are rejected', async () => {
    const { manager, challenge } = await setup({
      auth: await agentAuth(),
      onAuth: questions([PASSWORD], ['x']),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('auth-failed');
    expect(challenge).not.toHaveBeenCalled();
  });

  it('pauses the connection timeout while the operator types', async () => {
    const { manager } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([CODE], ['123456']),
      connectTimeoutMs: 1_000,
      challenge: () => new Promise((resolve) => setTimeout(resolve, 1_500, '123456')),
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('connected');
  });

  it('still times out when the server stops responding', async () => {
    const { manager } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: () => undefined,
      connectTimeoutMs: 300,
    });
    await expect(manager.connect('web')).rejects.toThrow('Timed out while waiting for handshake');
  });

  it('fails without retrying when the operator cancels', async () => {
    const { manager } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([CODE], ['123456']),
      challenge: async () => {
        throw new Error('opsh: SSH authentication for web was cancelled');
      },
    });
    await manager.connect('web');
    expect(manager.status('web')).toBe('auth-failed');
    expect(manager.error('web')).toContain('cancelled');
  });

  it('withdraws the question when the server closes the connection', async () => {
    let promptSignal: AbortSignal | undefined;
    const { manager, challenge, connections } = await setup({
      auth: { type: 'keyboard-interactive' },
      onAuth: questions([CODE], ['123456']),
      challenge: (_host, _question, signal) => {
        promptSignal = signal;
        return new Promise(() => undefined);
      },
    });
    const connecting = manager.connect('web');
    const outcome = expect(connecting).rejects.toThrow();
    await vi.waitFor(() => expect(challenge).toHaveBeenCalled());
    connections[0]!.end();
    await outcome;
    expect(promptSignal?.aborted).toBe(true);
  });
});
