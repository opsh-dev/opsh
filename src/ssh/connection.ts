import fs from 'node:fs/promises';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Client as SshClient, ClientChannel, ConnectConfig, SFTPWrapper, Stats } from 'ssh2';
import type { HostConfig, SshConfig } from '../config/types.js';
import { expandHome } from '../util/paths.js';
import type { ExecOptions, ExecResult, RunningCommand, RunStopReason } from '../core/types.js';
import { CappedText } from './capture.js';
import { KnownHosts, keyTypeFromBlob, hostKeyErrorMessage, type HostKeyVerification } from './knownHosts.js';
import { RemoteTerminal, type TerminalHandlers, type TerminalOptions } from './terminal.js';

export class SshAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SshAuthError';
  }
}

export class SshHostKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SshHostKeyError';
  }
}

export interface SshSecretPrompts {
  password(host: string, label: string, signal?: AbortSignal): Promise<string>;
  passphrase(host: string, keyPath: string, signal?: AbortSignal): Promise<string>;
}

interface ProxyTarget {
  host: HostConfig;
  via?: string;
}

function isEncryptedKeyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /passphrase|encrypted/i.test(message);
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 2 || code === 'ENOENT' || code === 'NO_SUCH_FILE') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /no such file|not found/i.test(message);
}

type Ssh2 = typeof import('ssh2');
let ssh2Module: Ssh2 | undefined;

/** ssh2 is only needed once a host connects, so it does not delay startup. */
async function loadSsh2(): Promise<Ssh2> {
  ssh2Module ??= (await import('ssh2')).default as unknown as Ssh2;
  return ssh2Module;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export class SshConnection {
  private client?: SshClient;
  private connected = false;
  private jumpClients: SshClient[] = [];
  private lastHostKey?: HostKeyVerification;
  readonly events = new EventEmitter();

  constructor(
    readonly host: HostConfig,
    private readonly sshConfig: SshConfig,
    private readonly hostMap: Map<string, HostConfig>,
    private readonly prompts: SshSecretPrompts,
    private readonly knownHosts: KnownHosts,
  ) {}

  get isConnected(): boolean {
    return this.connected;
  }

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.connected && this.client) return;
    await this.close();
    const ssh2 = await loadSsh2();
    const proxies = this.resolveProxyChain();
    let sock: any;
    for (const [index, proxy] of proxies.entries()) {
      const jumpClient = this.makeClient(ssh2);
      await this.connectClient(jumpClient, proxy.host, sock, signal);
      this.jumpClients.push(jumpClient);
      const next = proxies[index + 1]?.host ?? this.host;
      sock = await new Promise((resolve, reject) => {
        jumpClient.forwardOut('127.0.0.1', 0, next.address, next.port, (error, stream) => {
          if (error) reject(error);
          else resolve(stream);
        });
      });
    }

    const client = this.makeClient(ssh2);
    await this.connectClient(client, this.host, sock, signal);
    this.client = client;
    this.connected = true;
    client.on('close', () => {
      this.connected = false;
      this.events.emit('close');
    });
  }

  private resolveProxyChain(): ProxyTarget[] {
    if (!this.host.proxyJump) return [];
    const chain: ProxyTarget[] = [];
    for (const raw of this.host.proxyJump.split(',').map((item) => item.trim()).filter(Boolean)) {
      const known = this.hostMap.get(raw);
      if (known) {
        chain.push({ host: known });
        continue;
      }
      // Support user@address:port syntax for jump hosts not present in hosts.yaml.
      const userMatch = /^([^@]+)@(.+)$/.exec(raw);
      const user = userMatch ? userMatch[1]! : os.userInfo().username;
      const rest = userMatch ? userMatch[2]! : raw;
      const [address, portText] = rest.split(':');
      chain.push({
        host: {
          name: raw,
          address: address!,
          port: Number(portText ?? '22') || 22,
          user,
          auth: { type: 'agent' },
          tags: [],
        },
      });
    }
    return chain;
  }

  private makeClient(ssh2: Ssh2): SshClient {
    return new ssh2.Client();
  }

  private async connectClient(
    client: SshClient,
    target: HostConfig,
    sock: any,
    signal?: AbortSignal,
  ): Promise<void> {
    const config: ConnectConfig = {
      host: target.address,
      port: target.port,
      username: target.user,
      readyTimeout: this.sshConfig.connectTimeoutMs,
      keepaliveInterval: this.sshConfig.keepaliveIntervalMs,
      keepaliveCountMax: this.sshConfig.keepaliveCountMax,
      ...(sock ? { sock } : {}),
      hostVerifier: (key: Buffer, callback: (valid: boolean) => void) => {
        void this.knownHosts
          .verify(target.address, target.port, key)
          .then(async (verification) => {
            this.lastHostKey = verification;
            if (verification.status === 'match') return callback(true);
            if (verification.status === 'unknown' && this.sshConfig.hostKeyPolicy === 'accept-new') {
              await this.knownHosts.trust(target.address, target.port, key, keyTypeFromBlob(key));
              return callback(true);
            }
            callback(false);
          })
          .catch(() => callback(false));
      },
    };

    if (target.auth.type === 'agent') {
      if (!process.env.SSH_AUTH_SOCK) {
        throw new SshAuthError(
          `opsh: ${target.name} uses ssh-agent but SSH_AUTH_SOCK is not set. Start an agent or configure a key in hosts.yaml.`,
        );
      }
      config.agent = process.env.SSH_AUTH_SOCK;
    } else if (target.auth.type === 'key') {
      const keyPath = expandHome(target.auth.keyPath);
      let key: Buffer;
      try {
        key = await fs.readFile(keyPath);
      } catch {
        throw new SshAuthError(`opsh: cannot read private key ${keyPath} for ${target.name}`);
      }
      config.privateKey = key;
      if (target.auth.passphraseEnv && process.env[target.auth.passphraseEnv]) {
        config.passphrase = process.env[target.auth.passphraseEnv];
      } else {
        const parsed = (await loadSsh2()).utils.parseKey(key);
        if (parsed instanceof Error && isEncryptedKeyError(parsed)) {
          config.passphrase = await this.prompts.passphrase(target.name, keyPath, signal);
        }
      }
    } else if (target.auth.type === 'password') {
      config.password = await this.prompts.password(target.name, 'SSH password', signal);
    } else {
      config.tryKeyboard = true;
      config.password = await this.prompts.password(target.name, 'SSH password', signal);
    }

    if (target.auth.type !== 'password' && target.auth.type !== 'keyboard-interactive') {
      config.tryKeyboard = true;
    }

    const password = config.password;
    if (target.auth.type === 'keyboard-interactive') {
      config.tryKeyboard = true;
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(prompts.map(() => password ?? ''));
      });
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const onReady = (): void => finish();
      const onError = (error: Error & { level?: string }): void => {
        const hostKeyFailure = this.lastHostKey && this.lastHostKey.status !== 'match';
        if (hostKeyFailure) {
          finish(new SshHostKeyError(hostKeyErrorMessage(this.lastHostKey!)));
          return;
        }
        if (error.level === 'client-authentication' || /authentication methods failed|authentication failed/i.test(error.message)) {
          finish(new SshAuthError(`opsh: authentication failed for ${target.name} (${target.user}@${target.address}:${target.port}).`));
          return;
        }
        finish(error);
      };
      const onAbort = (): void => finish(new Error('opsh: connection cancelled'));
      const cleanup = (): void => {
        client.removeListener('ready', onReady);
        client.removeListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      client.once('ready', onReady);
      client.on('error', onError);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        client.connect(config);
      } catch (error) {
        finish(error as Error);
      }
    });
  }

  /**
   * Start a command and return a handle immediately. The caller owns the
   * handle: `stop()` requests termination and `result` always resolves with
   * the captured result, including for a cancelled or timed-out run.
   */
  async startExec(command: string, options: ExecOptions): Promise<RunningCommand> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    const started = Date.now();
    const client = this.client;

    if (options.signal?.aborted) {
      return {
        pid: undefined,
        startedAt: started,
        result: Promise.resolve<ExecResult>({
          exitCode: null,
          stdout: '',
          stderr: '',
          timedOut: false,
          remoteKilled: false,
          stopReason: 'cancelled',
          durationMs: 0,
        }),
        stop: () => undefined,
      };
    }

    let timedOut = false;
    let remoteKilled = false;
    let stopReason: RunStopReason | undefined;
    const stdout = new CappedText(options.maxCaptureBytes);
    const stderr = new CappedText(options.maxCaptureBytes);
    let markerPid: number | undefined;
    let markerConsumed = false;
    let preamble = '';
    let exitCode: number | null = null;
    let signal: string | undefined;
    let stream: ClientChannel | undefined;
    let timer: NodeJS.Timeout | undefined;
    let closeTimer: NodeJS.Timeout | undefined;
    let done = false;
    /** A stop requested before the pid marker arrived; applied when it does. */
    let pendingStop: RunStopReason | undefined;
    /** The remote kill has been issued; a later stop must not issue it twice. */
    let killIssued = false;

    let resolveResult!: (result: ExecResult) => void;
    let rejectResult!: (error: Error) => void;
    const result = new Promise<ExecResult>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });

    const encodedCommand = shellQuote(command);
    // The remote shell is normally a process-group leader, which makes
    // `setsid` fork and return 0 to sshd before the command finishes. Run it
    // from a child shell that is not a leader, then wait for the session leader
    // so the command's exit status reaches the channel.
    const insideSession = `printf "__OPSH_PID__=%s\\n" "$$"; exec sh -c "$1"`;
    // The no-op makes the shell fork `setsid` instead of exec'ing it. `setsid`
    // only forks when its caller is a process-group leader, and that would lose
    // the command's exit status.
    const session = `:; setsid sh -c ${shellQuote(insideSession)} sh "$1"; exit $?`;
    const wrapper = `sh -c ${shellQuote(session)} sh ${encodedCommand}`;
    const remote = options.sudoPassword ? `sudo -S -p '' ${wrapper}` : wrapper;

    const finalize = (error?: Error): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (closeTimer) clearTimeout(closeTimer);
      options.signal?.removeEventListener('abort', onAbort);
      const execResult: ExecResult = {
        exitCode,
        ...(signal ? { signal } : {}),
        stdout: stdout.text,
        stderr: stderr.text,
        ...(stdout.truncated ? { stdoutTruncated: true } : {}),
        ...(stderr.truncated ? { stderrTruncated: true } : {}),
        stdoutBytes: stdout.totalBytes,
        stderrBytes: stderr.totalBytes,
        timedOut,
        remoteKilled,
        ...(stopReason ? { stopReason } : {}),
        durationMs: Date.now() - started,
      };
      if (error) rejectResult(error);
      else resolveResult(execResult);
    };

    const killRemote = (): void => {
      if (!markerPid || done) return;
      remoteKilled = true;
      const killedPid = markerPid;
      client.exec(
        `kill -TERM -- -${killedPid} 2>/dev/null || kill -TERM ${killedPid} 2>/dev/null; sleep 0.3; kill -KILL -- -${killedPid} 2>/dev/null || kill -KILL ${killedPid} 2>/dev/null`,
        (error, killStream) => {
          if (error) return;
          killStream.on('close', () => undefined);
          killStream.resume();
        },
      );
    };

    const requestStop = (reason: RunStopReason = 'killed'): void => {
      if (done) return;
      if (!stopReason) stopReason = reason;
      if (!markerPid) {
        // The channel is still opening. Remember the reason, kill once the pid
        // is known, and force the channel closed if the marker never arrives.
        pendingStop = stopReason;
        if (!closeTimer) {
          closeTimer = setTimeout(() => {
            stream?.close();
            finalize();
          }, 1500);
        }
        return;
      }
      if (killIssued) return;
      killIssued = true;
      if (stopReason === 'timeout') timedOut = true;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
      }
      killRemote();
      // Cancellation closes at once; a timeout gets a moment for the remote
      // kill to land and the channel to close on its own.
      closeTimer = setTimeout(
        () => {
          stream?.close();
          finalize();
        },
        stopReason === 'cancelled' ? 0 : 1500,
      );
    };

    const onAbort = (): void => requestStop('cancelled');

    client.exec(remote, (error, channel) => {
      if (error) {
        finalize(error);
        return;
      }
      stream = channel;
      if (options.signal?.aborted) {
        requestStop('cancelled');
      } else {
        options.signal?.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => requestStop('timeout'), options.timeoutMs);
      if (options.sudoPassword) {
        channel.write(`${options.sudoPassword}\n`);
      }
      channel.end();
      channel.on('data', (chunk: Buffer) => {
        let text = chunk.toString('utf8');
        if (!markerConsumed) {
          const combined = preamble + text;
          const newline = combined.indexOf('\n');
          if (newline < 0) {
            preamble = combined;
            return;
          }
          const firstLine = combined.slice(0, newline);
          const match = /^__OPSH_PID__=(\d+)/.exec(firstLine);
          if (match) {
            markerPid = Number(match[1]);
            options.onPid?.(markerPid);
            text = combined.slice(newline + 1);
          } else {
            text = combined;
          }
          preamble = '';
          markerConsumed = true;
          if (pendingStop) {
            const reason = pendingStop;
            pendingStop = undefined;
            requestStop(reason);
          }
        }
        if (text) {
          stdout.append(text);
          options.onStdout?.(text);
        }
      });
      channel.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr.append(text);
        options.onStderr?.(text);
      });
      channel.on('exit', (code: number | null, receivedSignal?: string) => {
        exitCode = code;
        signal = receivedSignal;
      });
      channel.on('close', () => {
        finalize();
      });
      channel.on('error', (streamError: Error) => {
        finalize(streamError);
      });
    });

    return {
      get pid() {
        return markerPid;
      },
      startedAt: started,
      result,
      stop: requestStop,
    };
  }

  async exec(command: string, options: ExecOptions): Promise<ExecResult> {
    return (await this.startExec(command, options)).result;
  }

  /** Open an interactive PTY channel for the operator. Not used by the agent. */
  async openTerminal(options: TerminalOptions, handlers: TerminalHandlers): Promise<RemoteTerminal> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    const client = this.client;
    const pty = {
      term: options.term,
      cols: options.cols,
      rows: options.rows,
      width: 0,
      height: 0,
    };
    return new Promise<RemoteTerminal>((resolve, reject) => {
      const onChannel = (error: Error | undefined, channel: ClientChannel): void => {
        if (error || !channel) {
          reject(error ?? new Error(`opsh: ${this.host.name} did not open a terminal`));
          return;
        }
        channel.on('data', (chunk: Buffer) => handlers.onData(chunk));
        channel.stderr?.on('data', (chunk: Buffer) => handlers.onData(chunk));
        channel.on('close', (code: number | null, signal?: string) =>
          handlers.onClose(code ?? null, signal),
        );
        channel.on('error', (streamError: Error) => handlers.onError?.(streamError));
        resolve(new RemoteTerminal(channel));
      };
      if (options.command) client.exec(options.command, { pty }, onChannel);
      else client.shell(pty, onChannel);
    });
  }

  async readFile(path: string, maxBytes: number, timeoutMs = 30_000): Promise<{
    content: string;
    truncated: boolean;
    size: number;
    mode?: number;
    uid?: number;
    gid?: number;
    mtimeMs?: number;
  }> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`opsh: read_file timed out on ${this.host.name}`)), timeoutMs);
      this.client!.sftp((error, sftp) => {
        if (error) {
          clearTimeout(timer);
          reject(error);
          return;
        }
        sftp.open(path, 'r', (openError, handle) => {
          if (openError) {
            clearTimeout(timer);
            sftp.end();
            reject(openError);
            return;
          }
          sftp.fstat(handle, (statError, stats) => {
            if (statError) {
              clearTimeout(timer);
              sftp.close(handle, () => sftp.end());
              reject(statError);
              return;
            }
            const size = Number(stats.size);
            const length = Math.min(size, maxBytes);
            const buffer = Buffer.alloc(length);
            const done = (content: string): void => {
              clearTimeout(timer);
              sftp.close(handle, () => sftp.end());
              resolve({
                content,
                truncated: size > length,
                size,
                mode: Number(stats.mode) & 0o777,
                uid: Number(stats.uid),
                gid: Number(stats.gid),
                mtimeMs: Number(stats.mtime) * 1000,
              });
            };
            if (length === 0) return done('');
            sftp.read(handle, buffer, 0, length, 0, (readError, bytesRead) => {
              if (readError) {
                clearTimeout(timer);
                sftp.close(handle, () => sftp.end());
                reject(readError);
                return;
              }
              done(buffer.subarray(0, bytesRead).toString('utf8'));
            });
          });
        });
      });
    });
  }

  async writeFile(path: string, content: string, mode = 0o644, timeoutMs = 30_000): Promise<void> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`opsh: write_file timed out on ${this.host.name}`)), timeoutMs);
      this.client!.sftp((error, sftp) => {
        if (error) {
          clearTimeout(timer);
          reject(error);
          return;
        }
        const data = Buffer.from(content, 'utf8');
        sftp.writeFile(path, data, { mode }, (writeError) => {
          if (writeError) {
            clearTimeout(timer);
            sftp.end();
            reject(writeError);
            return;
          }
          sftp.chmod(path, mode, (chmodError) => {
            clearTimeout(timer);
            sftp.end();
            if (chmodError) reject(chmodError);
            else resolve();
          });
        });
      });
    });
  }

  /**
   * Replace a file atomically after verifying it still matches the snapshot
   * the operator approved. The temporary file lives beside the target so the
   * final rename is same-filesystem. Existing metadata is preserved, and a
   * `.opsh.bak` copy is written before replacement.
   */
  async writeFileAtomic(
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
    },
  ): Promise<{ backupPath?: string }> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    const timeoutMs = options.timeoutMs ?? 30_000;
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`opsh: write_file timed out on ${this.host.name}`)),
        timeoutMs,
      );
      this.client!.sftp((error, session) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(session);
      });
    });

    const token = `${process.pid}.${randomBytes(4).toString('hex')}`;
    const tempPath = `${path}.opsh.${token}.tmp`;
    const backupPath = `${path}.opsh.bak`;
    let renamed = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const callVoid = (run: (done: (error?: Error | null) => void) => void): Promise<void> =>
      new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
    const lstat = (target: string): Promise<Stats> =>
      new Promise((resolve, reject) =>
        sftp.lstat(target, (error, stats) => (error ? reject(error) : resolve(stats))),
      );
    const stat = (target: string): Promise<Stats> =>
      new Promise((resolve, reject) =>
        sftp.stat(target, (error, stats) => (error ? reject(error) : resolve(stats))),
      );
    const write = (target: string, data: Buffer, mode: number): Promise<void> =>
      callVoid((done) => sftp.writeFile(target, data, { mode }, done));
    const chmod = (target: string, mode: number): Promise<void> =>
      callVoid((done) => sftp.chmod(target, mode, done));
    const chown = (target: string, uid: number, gid: number): Promise<void> =>
      callVoid((done) => sftp.chown(target, uid, gid, done));
    const unlink = (target: string): Promise<void> =>
      callVoid((done) => sftp.unlink(target, done));
    const rename = (from: string, to: string): Promise<void> =>
      callVoid((done) => sftp.rename(from, to, done));
    const posixRename = (from: string, to: string): Promise<void> =>
      callVoid((done) => sftp.ext_openssh_rename(from, to, done));
    const fsync = async (target: string): Promise<void> => {
      const handle = await new Promise<Buffer>((resolve, reject) =>
        sftp.open(target, 'r', (error, value) => (error ? reject(error) : resolve(value))),
      );
      try {
        await new Promise<void>((resolve) => {
          sftp.ext_openssh_fsync(handle, () => resolve());
        });
      } finally {
        await callVoid((done) => sftp.close(handle, done)).catch(() => {});
      }
    };
    const matchesApproved = async (): Promise<void> => {
      const current = await this.readFile(path, options.expected.size + 1, timeoutMs);
      if (current.truncated || current.size !== options.expected.size) {
        throw new Error(`opsh: ${path} changed on ${this.host.name} during approval`);
      }
      if (createHash('sha256').update(current.content, 'utf8').digest('hex') !== options.expected.hash) {
        throw new Error(`opsh: ${path} changed on ${this.host.name} during approval`);
      }
      if (((current.mode ?? options.expected.mode) & 0o777) !== (options.expected.mode & 0o777)) {
        throw new Error(`opsh: ${path} mode changed on ${this.host.name} during approval`);
      }
      if (
        options.expected.uid !== undefined &&
        options.expected.gid !== undefined &&
        current.uid !== undefined &&
        current.gid !== undefined &&
        (current.uid !== options.expected.uid || current.gid !== options.expected.gid)
      ) {
        throw new Error(`opsh: ${path} ownership changed on ${this.host.name} during approval`);
      }
    };
    const preserveMetadata = async (target: string, mode: number): Promise<void> => {
      await chmod(target, mode);
      const current = await stat(target);
      if (
        options.expected.uid !== undefined &&
        options.expected.gid !== undefined &&
        (Number(current.uid) !== options.expected.uid || Number(current.gid) !== options.expected.gid)
      ) {
        await chown(target, options.expected.uid, options.expected.gid);
      }
    };

    const work = (async (): Promise<{ backupPath?: string }> => {
      let previous: Stats | undefined;
      try {
        previous = await lstat(path);
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
      }
      if (previous?.isSymbolicLink()) {
        throw new Error(`opsh: refusing to replace symbolic link ${path} on ${this.host.name}`);
      }
      if (previous && !previous.isFile()) {
        throw new Error(`opsh: ${path} on ${this.host.name} is not a regular file`);
      }
      if (Boolean(previous) !== options.expected.exists) {
        throw new Error(`opsh: ${path} changed on ${this.host.name} during approval`);
      }
      if (previous) await matchesApproved();

      if (previous && options.backup) {
        // The backup is complete before the target is touched, and retains the
        // original mode and ownership.
        let backupPrevious: Stats | undefined;
        try {
          backupPrevious = await lstat(backupPath);
        } catch (error) {
          if (!isMissingFileError(error)) throw error;
        }
        if (backupPrevious && (backupPrevious.isSymbolicLink() || !backupPrevious.isFile())) {
          throw new Error(`opsh: refusing to replace non-regular backup ${backupPath}`);
        }
        const previousContent = await this.readFile(
          path,
          options.expected.size + 1,
          timeoutMs,
        );
        await write(backupPath, Buffer.from(previousContent.content, 'utf8'), options.expected.mode);
        await preserveMetadata(backupPath, options.expected.mode);
      }

      await write(tempPath, Buffer.from(content, 'utf8'), options.mode);
      await chmod(tempPath, options.mode);
      await preserveMetadata(tempPath, options.mode);
      await fsync(tempPath).catch(() => {});
      if (previous) await matchesApproved();
      if (cancelled) throw new Error(`opsh: write_file timed out on ${this.host.name}`);

      if (previous) {
        try {
          await posixRename(tempPath, path);
        } catch (error) {
          // Older servers may not expose OpenSSH's atomic overwrite rename.
          // Move the current file aside, install the new one, then remove the
          // displaced copy; restore it if the install fails.
          const displaced = `${path}.opsh.${token}.old`;
          try {
            await rename(path, displaced);
            try {
              await rename(tempPath, path);
              await unlink(displaced).catch(() => {});
            } catch (installError) {
              await rename(displaced, path).catch(() => {});
              throw installError;
            }
          } catch {
            throw error;
          }
        }
      } else {
        await rename(tempPath, path);
      }
      renamed = true;
      return previous && options.backup ? { backupPath } : {};
    })();
    work.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        cancelled = true;
        sftp.end();
        reject(new Error(`opsh: write_file timed out on ${this.host.name}`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      if (!renamed) await unlink(tempPath).catch(() => {});
      sftp.end();
    }
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = undefined;
    this.connected = false;
    for (const jump of this.jumpClients) {
      try {
        jump.end();
      } catch {
        // Ignore close errors.
      }
    }
    this.jumpClients = [];
    if (client) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1000);
        client.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          client.end();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }
  }
}
