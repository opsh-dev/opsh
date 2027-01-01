import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { AppConfig, HostConfig, SshConfig } from '../../../src/config/types.js';
import type { SshSecretPrompts } from '../../../src/ssh/connection.js';

const execFileAsync = promisify(execFile);

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('could not allocate port'));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number, child: ChildProcess, logFile: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) {
      const log = await fs.readFile(logFile, 'utf8').catch(() => '');
      throw new Error(`sshd exited early (${child.exitCode}):\n${log}`);
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect({ host: '127.0.0.1', port });
        socket.once('connect', () => {
          socket.end();
          resolve();
        });
        socket.once('error', reject);
      });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
  }
  throw new Error(`sshd did not listen on port ${port}`);
}

/** Set by `npm run test:hosts`: tests use this disposable host instead of starting their own sshd. */
export const externalHost = process.env.OPSH_TEST_HOST_PORT
  ? {
      port: Number(process.env.OPSH_TEST_HOST_PORT),
      user: 'free',
      key: process.env.OPSH_TEST_KEY!,
      knownHosts: process.env.OPSH_TEST_KNOWN_HOSTS!,
    }
  : undefined;

export class LocalSshd {
  private child?: ChildProcess;
  private constructor(
    readonly dir: string,
    readonly port: number,
    readonly hostKeyType: string,
    readonly hostKeyBase64: string,
    readonly userKey: string,
    readonly unauthorizedKey: string,
    readonly knownHostsFile: string,
  ) {}

  static async create(options: { path?: string; sftpArgs?: string } = {}): Promise<LocalSshd> {
    if (externalHost) {
      const { port, key, knownHosts } = externalHost;
      const [, type, base64] = (await fs.readFile(knownHosts, 'utf8')).trim().split(' ');
      return new LocalSshd(path.dirname(key), port, type!, base64!, key, key, knownHosts);
    }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-sshd-'));
    const hostKey = path.join(dir, 'host_ed25519');
    const userKey = path.join(dir, 'user_ed25519');
    const unauthorizedKey = path.join(dir, 'unauthorized_ed25519');
    await execFileAsync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]);
    await execFileAsync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', userKey]);
    await execFileAsync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', unauthorizedKey]);
    const authorized = path.join(dir, 'authorized_keys');
    await fs.writeFile(authorized, await fs.readFile(`${userKey}.pub`, 'utf8'), { mode: 0o600 });
    const hostPub = (await fs.readFile(`${hostKey}.pub`, 'utf8')).trim().split(/\s+/);
    const port = await freePort();
    const hostKeyType = hostPub[0]!;
    const hostKeyBase64 = hostPub[1]!;
    const knownHostsFile = path.join(dir, 'known_hosts');
    await fs.writeFile(knownHostsFile, `[127.0.0.1]:${port} ${hostKeyType} ${hostKeyBase64}\n`, { mode: 0o600 });
    const logFile = path.join(dir, 'sshd.log');
    const configFile = path.join(dir, 'sshd_config');
    await fs.writeFile(
      configFile,
      `Port ${port}
ListenAddress 127.0.0.1
HostKey ${hostKey}
PidFile ${path.join(dir, 'sshd.pid')}
AuthorizedKeysFile ${authorized}
StrictModes no
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
PermitRootLogin no
AllowTcpForwarding yes
AllowAgentForwarding no
GatewayPorts no
Subsystem sftp internal-sftp${options.sftpArgs ? ` ${options.sftpArgs}` : ''}
MaxStartups 100
MaxSessions 100
LogLevel ERROR
${options.path ? `SetEnv PATH=${options.path}\n` : ''}`,
    );
    const fixture = new LocalSshd(dir, port, hostKeyType, hostKeyBase64, userKey, unauthorizedKey, knownHostsFile);
    fixture.child = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', configFile], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    fixture.child.stderr?.on('data', (chunk: Buffer) => {
      void fs.appendFile(logFile, chunk).catch(() => undefined);
    });
    fixture.child.stdout?.on('data', (chunk: Buffer) => {
      void fs.appendFile(logFile, chunk).catch(() => undefined);
    });
    await waitForPort(port, fixture.child, logFile);
    return fixture;
  }

  get user(): string {
    return externalHost?.user ?? os.userInfo().username;
  }

  hostConfig(name = 'local', patch: Partial<HostConfig> = {}): HostConfig {
    return {
      name,
      address: '127.0.0.1',
      port: this.port,
      user: this.user,
      auth: { type: 'key', keyPath: this.userKey },
      tags: [],
      ...patch,
    };
  }

  knownHostsLine(): string {
    return `[127.0.0.1]:${this.port} ${this.hostKeyType} ${this.hostKeyBase64}\n`;
  }

  async stop(): Promise<void> {
    if (!this.child || this.child.exitCode !== null) return;
    this.child.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => this.child?.once('exit', () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);
    if (this.child.exitCode === null) this.child.kill('SIGKILL');
    await fs.rm(this.dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function testSshConfig(knownHostsFile?: string): SshConfig {
  return {
    knownHostsFile: knownHostsFile ?? path.join(os.tmpdir(), 'opsh-missing-known-hosts'),
    hostKeyPolicy: 'strict',
    keepaliveIntervalMs: 5000,
    keepaliveCountMax: 2,
    connectTimeoutMs: 5000,
  };
}

export function testAppConfig(): AppConfig {
  return {
    ...DEFAULT_CONFIG.app,
    reconnect: { enabled: false, initialDelayMs: 100, maxDelayMs: 500, maxAttempts: 1 },
  };
}

export const noPrompts: SshSecretPrompts = {
  password: async () => {
    throw new Error('unexpected password prompt');
  },
  passphrase: async () => {
    throw new Error('unexpected passphrase prompt');
  },
  challenge: async () => {
    throw new Error('unexpected login question');
  },
};
