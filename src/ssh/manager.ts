import { EventEmitter } from 'node:events';
import type { AppConfig, HostConfig, SshConfig, TargetPlatform } from '../config/types.js';
import type {
  ConnectionStatus,
  ExecOptions,
  ExecResult,
  HostView,
  RemoteDirectoryEntry,
  RunningCommand,
  SudoAccess,
} from '../core/types.js';
import type { RemoteFileStat, TransferLimits, UploadOptions } from './sftpTransfer.js';
import type { SudoFile } from './sudoFiles.js';
import { KnownHosts } from './knownHosts.js';
import { SshAuthError, SshConnection, SshHostKeyError, type SshSecretPrompts } from './connection.js';

const SUDO_CHECK_TIMEOUT_MS = 10_000;

export function reconnectDelay(attempt: number, initialDelayMs: number, maxDelayMs: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(maxDelayMs, initialDelayMs * 2 ** (safeAttempt - 1));
}

/** One connection attempt, shared by every caller that asks for the host meanwhile. */
interface ConnectAttempt {
  promise: Promise<void>;
  /** Callers still interested. The attempt is cancelled when the last one aborts. */
  waiters: number;
}

interface Managed {
  connection?: SshConnection;
  status: ConnectionStatus;
  attempt: number;
  error?: string;
  lastConnectedAt?: number;
  timer?: NodeJS.Timeout;
  generation: number;
  desired: boolean;
  connecting?: ConnectAttempt;
  closeHandler?: () => void;
}

export interface ConnectionManagerOptions {
  hosts: HostConfig[];
  app: AppConfig;
  ssh: SshConfig;
  prompts: SshSecretPrompts;
  knownHosts?: KnownHosts;
}

export class ConnectionManager extends EventEmitter {
  private readonly hostMap: Map<string, HostConfig>;
  private readonly managed = new Map<string, Managed>();
  private readonly knownHosts: KnownHosts;
  private shuttingDown = false;
  private readonly passwordCache = new Map<string, string>();
  private readonly passphraseCache = new Map<string, string>();

  constructor(private readonly options: ConnectionManagerOptions) {
    super();
    this.hostMap = new Map(options.hosts.map((host) => [host.name, host]));
    this.knownHosts = options.knownHosts ?? new KnownHosts(options.ssh.knownHostsFile, options.ssh.hostKeyPolicy);
    for (const host of options.hosts) {
      this.managed.set(host.name, {
        status: 'disconnected',
        attempt: 0,
        generation: 0,
        desired: false,
      });
    }
  }

  get hosts(): HostConfig[] {
    return [...this.hostMap.values()];
  }

  getHost(name: string): HostConfig | undefined {
    return this.hostMap.get(name);
  }

  addHost(host: HostConfig): void {
    this.hostMap.set(host.name, host);
    if (!this.managed.has(host.name)) {
      this.managed.set(host.name, { status: 'disconnected', attempt: 0, generation: 0, desired: false });
    }
    this.emit('hosts', this.list());
  }

  /**
   * Replace an existing host while keeping its position in the list. Editing
   * used to remove and re-add the host, which moved it to the end and could
   * desynchronize the sidebar from the host list.
   */
  replaceHost(originalName: string, host: HostConfig): void {
    if (!this.hostMap.has(originalName)) {
      this.addHost(host);
      return;
    }

    // Any connection belongs to the previous configuration. Close it and
    // reset the managed state to disconnected; the close is asynchronous.
    void this.disconnect(originalName);
    this.clearCredentialCaches(originalName);

    const hostEntries = [...this.hostMap.entries()];
    const managedByName = new Map(this.managed.entries());
    this.hostMap.clear();
    this.managed.clear();

    for (const [name, value] of hostEntries) {
      if (name === originalName) {
        this.hostMap.set(host.name, host);
        this.managed.set(host.name, {
          status: 'disconnected',
          attempt: 0,
          generation: 0,
          desired: false,
        });
      } else {
        this.hostMap.set(name, value);
        const managed = managedByName.get(name);
        if (managed) this.managed.set(name, managed);
      }
    }

    if (!this.hostMap.has(host.name)) this.hostMap.set(host.name, host);
    if (!this.managed.has(host.name)) {
      this.managed.set(host.name, { status: 'disconnected', attempt: 0, generation: 0, desired: false });
    }

    this.emit('hosts', this.list());
  }

  removeHost(name: string): void {
    void this.disconnect(name);
    this.hostMap.delete(name);
    this.managed.delete(name);
    this.emit('hosts', this.list());
  }

  status(name: string): ConnectionStatus {
    return this.managed.get(name)?.status ?? 'disconnected';
  }

  error(name: string): string | undefined {
    return this.managed.get(name)?.error;
  }

  attempt(name: string): number {
    return this.managed.get(name)?.attempt ?? 0;
  }

  list(): HostView[] {
    return [...this.hostMap.values()].map((host) => {
      const managed = this.managed.get(host.name)!;
      return {
        host,
        status: managed.status,
        attempt: managed.attempt,
        ...(managed.error ? { error: managed.error } : {}),
        ...(managed.lastConnectedAt ? { lastConnectedAt: managed.lastConnectedAt } : {}),
      };
    });
  }

  private setStatus(name: string, status: ConnectionStatus, patch: Partial<Managed> = {}): void {
    const managed = this.managed.get(name);
    if (!managed) return;
    Object.assign(managed, patch, { status });
    if (status === 'connected') managed.error = patch.error;
    this.emit('status', this.list().find((view) => view.host.name === name));
  }

  private readonly prompts: SshSecretPrompts = {
    password: async (host, label, signal) => {
      const cached = this.passwordCache.get(host);
      if (cached) return cached;
      const password = await this.options.prompts.password(host, label, signal);
      this.passwordCache.set(host, password);
      return password;
    },
    passphrase: async (host, keyPath, signal) => {
      const key = `${host}:${keyPath}`;
      const cached = this.passphraseCache.get(key);
      if (cached) return cached;
      const passphrase = await this.options.prompts.passphrase(host, keyPath, signal);
      this.passphraseCache.set(key, passphrase);
      return passphrase;
    },
    challenge: (host, question, signal) => this.options.prompts.challenge(host, question, signal),
  };

  private clearCredentialCaches(name: string): void {
    this.passwordCache.delete(name);
    for (const key of this.passphraseCache.keys()) {
      if (key.startsWith(`${name}:`)) this.passphraseCache.delete(key);
    }
  }

  async connectAllEager(): Promise<void> {
    if (this.options.app.connectMode !== 'eager') return;
    await Promise.allSettled(
      this.options.hosts.map((host) => {
        if ((host.connect ?? this.options.app.connectMode) === 'eager') return this.connect(host.name);
        return Promise.resolve();
      }),
    );
  }

  /**
   * Connect a host, or join the attempt in progress. Aborting `signal` returns
   * at once, and ends the attempt only when no other caller waits for it.
   */
  async connect(name: string, signal?: AbortSignal): Promise<void> {
    const managed = this.managed.get(name);
    if (!managed) throw new Error(`opsh: unknown host "${name}"`);
    if (managed.status === 'connected' && managed.connection?.isConnected) return;
    if (signal?.aborted) throw new Error('opsh: connection cancelled');
    if (managed.connecting) return this.waitFor(name, managed.connecting, signal);
    managed.desired = true;
    managed.attempt = 0;
    managed.generation++;
    this.clearTimer(managed);
    return this.waitFor(name, this.track(managed, this.connectFresh(name, managed.generation, false)), signal);
  }

  private track(managed: Managed, promise: Promise<void>, waiters = 0): ConnectAttempt {
    const attempt: ConnectAttempt = { promise, waiters };
    managed.connecting = attempt;
    const clear = (): void => {
      if (managed.connecting === attempt) managed.connecting = undefined;
    };
    promise.then(clear, clear);
    return attempt;
  }

  private async waitFor(name: string, attempt: ConnectAttempt, signal?: AbortSignal): Promise<void> {
    attempt.waiters++;
    if (!signal) return attempt.promise;
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        attempt.waiters--;
        if (attempt.waiters === 0 && this.managed.get(name)?.connecting === attempt) void this.disconnect(name);
        reject(new Error('opsh: connection cancelled'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([attempt.promise, aborted]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private async connectFresh(name: string, generation: number, reconnecting: boolean): Promise<void> {
    const managed = this.managed.get(name);
    const host = this.hostMap.get(name);
    if (!managed || !host) return;
    if (managed.generation !== generation) return;
    this.setStatus(name, reconnecting ? 'reconnecting' : 'connecting', {
      error: undefined,
      attempt: reconnecting ? managed.attempt : 0,
    });
    try {
      if (managed.closeHandler) {
        managed.connection?.events.removeListener('close', managed.closeHandler);
        managed.closeHandler = undefined;
      }
      await managed.connection?.close();
      // Disconnected meanwhile: do not start a login nobody wants.
      if (managed.generation !== generation) return;
      const connection = new SshConnection(host, this.options.ssh, this.hostMap, this.prompts, this.knownHosts);
      managed.connection = connection;
      managed.closeHandler = () => {
        if (this.shuttingDown || !managed.desired || managed.generation !== generation) return;
        if (managed.status === 'connected') {
          this.scheduleReconnect(name, generation);
        }
      };
      connection.events.once('close', managed.closeHandler);
      await connection.connect();
      if (managed.generation !== generation) {
        await connection.close();
        return;
      }
      managed.attempt = 0;
      managed.lastConnectedAt = Date.now();
      this.setStatus(name, 'connected', { error: undefined, lastConnectedAt: managed.lastConnectedAt });
    } catch (error) {
      if (managed.generation !== generation) return;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof SshAuthError) {
        managed.desired = false;
        this.clearCredentialCaches(error.host);
        this.setStatus(name, 'auth-failed', { error: message });
        return;
      }
      if (error instanceof SshHostKeyError) {
        managed.desired = false;
        this.setStatus(name, 'error', { error: message });
        return;
      }
      if (/connection cancelled/i.test(message)) {
        managed.desired = false;
        this.clearCredentialCaches(name);
        this.setStatus(name, 'error', { error: message });
        return;
      }
      managed.error = message;
      if (managed.desired && this.options.app.reconnect.enabled) {
        this.scheduleReconnect(name, generation);
      } else {
        this.setStatus(name, 'error', { error: message });
      }
      throw error;
    }
  }

  private scheduleReconnect(name: string, generation: number): void {
    const managed = this.managed.get(name);
    if (!managed || managed.generation !== generation || this.shuttingDown) return;
    if (managed.attempt >= this.options.app.reconnect.maxAttempts) {
      managed.desired = false;
      this.setStatus(name, 'disconnected', { error: managed.error ?? 'Reconnect attempts exhausted.' });
      return;
    }
    managed.attempt++;
    const delay = reconnectDelay(managed.attempt, this.options.app.reconnect.initialDelayMs, this.options.app.reconnect.maxDelayMs);
    this.setStatus(name, 'reconnecting', { error: managed.error, attempt: managed.attempt });
    this.clearTimer(managed);
    managed.timer = setTimeout(() => {
      if (managed.generation !== generation || this.shuttingDown || !managed.desired) return;
      // The reconnect itself counts as a waiter, so stopping a task that joined it does not end it.
      this.track(managed, this.connectFresh(name, generation, true).catch(() => undefined), 1);
    }, delay);
    managed.timer.unref?.();
  }

  private clearTimer(managed: Managed): void {
    if (managed.timer) clearTimeout(managed.timer);
    managed.timer = undefined;
  }

  async disconnect(name: string): Promise<void> {
    const managed = this.managed.get(name);
    if (!managed) return;
    managed.desired = false;
    const generation = ++managed.generation;
    managed.connecting = undefined;
    this.clearTimer(managed);
    const connection = managed.connection;
    managed.connection = undefined;
    if (managed.closeHandler) {
      connection?.events.removeListener('close', managed.closeHandler);
      managed.closeHandler = undefined;
    }
    await connection?.close();
    // A new connection may have started while this one closed.
    if (managed.generation !== generation) return;
    this.setStatus(name, 'disconnected', { error: undefined, attempt: 0 });
  }

  async disconnectAll(): Promise<void> {
    await Promise.all(this.hosts.map((host) => this.disconnect(host.name)));
  }

  async reconnect(name: string): Promise<void> {
    await this.disconnect(name);
    await this.connect(name);
  }

  connection(name: string): SshConnection | undefined {
    const managed = this.managed.get(name);
    if (!managed?.connection?.isConnected) return undefined;
    return managed.connection;
  }

  async exec(name: string, command: string, options: ExecOptions): Promise<ExecResult> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.exec(command, options);
  }

  async startExec(name: string, command: string, options: ExecOptions): Promise<RunningCommand> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.startExec(command, options);
  }

  async readFile(
    name: string,
    path: string,
    maxBytes: number,
    timeoutMs?: number,
    offset?: number,
  ): Promise<{
    content: string;
    truncated: boolean;
    size: number;
    mode?: number;
    uid?: number;
    gid?: number;
    mtimeMs?: number;
  }> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.readFile(path, maxBytes, timeoutMs, offset);
  }

  async readFileWithSudo(
    name: string,
    path: string,
    maxBytes: number,
    sudo: SudoAccess,
    timeoutMs?: number,
  ): Promise<SudoFile | undefined> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.readFileWithSudo(path, maxBytes, sudo, timeoutMs);
  }

  /** Run a no-op exactly as a real command would run, to see whether sudo wants a password. */
  async hasPasswordlessSudo(name: string, signal?: AbortSignal): Promise<boolean> {
    const result = await this.exec(name, ':', {
      timeoutMs: SUDO_CHECK_TIMEOUT_MS,
      sudo: {},
      ...(signal ? { signal } : {}),
    });
    return result.exitCode === 0;
  }

  async listDirectory(name: string, path: string, timeoutMs?: number): Promise<RemoteDirectoryEntry[]> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.listDirectory(path, timeoutMs);
  }

  async deletePath(name: string, path: string, recursive: boolean, timeoutMs?: number): Promise<void> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.deletePath(path, recursive, timeoutMs);
  }

  async movePath(name: string, from: string, to: string, timeoutMs?: number): Promise<void> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.movePath(from, to, timeoutMs);
  }

  async makeDirectory(name: string, path: string, recursive: boolean, timeoutMs?: number): Promise<void> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.makeDirectory(path, recursive, timeoutMs);
  }

  async probePlatform(name: string, timeoutMs?: number): Promise<TargetPlatform | undefined> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.probePlatform(timeoutMs);
  }

  async writeFile(name: string, path: string, content: string, mode?: number, timeoutMs?: number): Promise<void> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.writeFile(path, content, mode, timeoutMs);
  }

  async writeFileAtomic(
    name: string,
    path: string,
    content: string,
    options: {
      mode: number;
      expected: {
        exists: boolean;
        size: number;
        mode: number;
        uid?: number;
        gid?: number;
        mtimeMs?: number;
        hash: string;
      };
      backup: boolean;
      timeoutMs?: number;
      sudo?: SudoAccess;
    },
  ): Promise<{ backupPath?: string }> {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection.writeFileAtomic(path, content, options);
  }

  private connected(name: string): SshConnection {
    const connection = this.connection(name);
    if (!connection) throw new Error(`opsh: ${name} is not connected (${this.status(name)})`);
    return connection;
  }

  async statFile(name: string, path: string, limits: TransferLimits): Promise<RemoteFileStat> {
    return this.connected(name).statFile(path, limits);
  }

  async uploadFile(
    name: string,
    path: string,
    source: AsyncIterable<Buffer>,
    options: UploadOptions,
  ): Promise<{ backupPath?: string }> {
    return this.connected(name).uploadFile(path, source, options);
  }

  async downloadFile(
    name: string,
    path: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    limits: TransferLimits,
  ): Promise<{ changed: boolean }> {
    return this.connected(name).downloadFile(path, approved, write, limits);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    await this.disconnectAll();
    this.passwordCache.clear();
    this.passphraseCache.clear();
  }
}
