import fs from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Client as SshClient, ClientChannel, ConnectConfig, Prompt, ServerHostKeyAlgorithm, SFTPWrapper, Stats } from 'ssh2';
import type { HostConfig, SshConfig, TargetPlatform } from '../config/types.js';
import { expandHome } from '../util/paths.js';
import type {
  ExecOptions,
  ExecResult,
  RemoteDirectoryEntry,
  RunningCommand,
  RunStopReason,
  SudoAccess,
} from '../core/types.js';
import { resolveTargetProfile, type TargetProfile } from '../core/profile.js';
import { CappedText } from './capture.js';
import { KnownHosts, keyTypeFromBlob, hostKeyErrorMessage, type HostKeyVerification } from './knownHosts.js';
import { ProxyCommandStream } from './proxyCommand.js';
import {
  downloadOverSftp,
  renameOver,
  statOverSftp,
  uploadOverSftp,
  type RemoteFileStat,
  type TransferLimits,
  type UploadOptions,
} from './sftpTransfer.js';
import { resolveProxyJump } from './proxyJump.js';
import { killScript } from './remoteKill.js';
import {
  readFileWithSudo,
  shellQuote,
  sudoPrefix,
  writeFileWithSudo,
  type SudoFile,
} from './sudoFiles.js';
import { RemoteTerminal, type TerminalHandlers, type TerminalOptions } from './terminal.js';

export class SshAuthError extends Error {
  constructor(
    message: string,
    /** The host that refused the login, which can be a jump host. */
    readonly host: string,
  ) {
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
  /** Answer one question the server asks during login, such as a one-time code. Never cached. */
  challenge(host: string, question: string, signal?: AbortSignal): Promise<string>;
}

/** Server-controlled text is bounded so the input stays visible at 80x24. */
const MAX_CHALLENGE_CHARS = 500;
const MAX_CHALLENGE_LINES = 10;

/** Whether a login question asks for the account password rather than a one-time code. */
function asksForPassword(prompt: Prompt): boolean {
  return (
    prompt.echo !== true &&
    /password/i.test(prompt.prompt) &&
    !/one[- ]?time|otp|token|code|verification|new password/i.test(prompt.prompt)
  );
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

/** Settle with `promise`, or reject as soon as `signal` aborts. */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error('opsh: connection cancelled'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Signature algorithms ssh2 offers, by the key type written in known_hosts. */
const HOST_KEY_ALGORITHMS: Readonly<Record<string, readonly ServerHostKeyAlgorithm[]>> = {
  'ssh-ed25519': ['ssh-ed25519'],
  'ecdsa-sha2-nistp256': ['ecdsa-sha2-nistp256'],
  'ecdsa-sha2-nistp384': ['ecdsa-sha2-nistp384'],
  'ecdsa-sha2-nistp521': ['ecdsa-sha2-nistp521'],
  'ssh-rsa': ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'],
};

/**
 * Prefer the key types already known for a host, as OpenSSH does. A server with
 * several keys would otherwise present one that is not in known_hosts, which
 * looks like a changed key. The other types stay available at the end, so a
 * server that no longer has the known key is still refused as a mismatch.
 */
function preferKnownKeyTypes(knownTypes: readonly string[]): ConnectConfig['algorithms'] {
  if (!knownTypes.some((type) => HOST_KEY_ALGORITHMS[type])) return undefined;
  const others = Object.entries(HOST_KEY_ALGORITHMS)
    .filter(([type]) => !knownTypes.includes(type))
    .flatMap(([, algorithms]) => algorithms);
  if (others.length === 0) return undefined;
  // A pattern skips an algorithm this runtime lacks; a plain name would throw.
  // ssh2 accepts patterns here, but its types do not list them.
  const append = others.map((name) => new RegExp(`^${name}$`)) as unknown as ServerHostKeyAlgorithm[];
  return { serverHostKey: { remove: others, append } } as ConnectConfig['algorithms'];
}

/** ssh2 is only needed once a host connects, so it does not delay startup. */
async function loadSsh2(): Promise<Ssh2> {
  ssh2Module ??= (await import('ssh2')).default as unknown as Ssh2;
  return ssh2Module;
}

/**
 * Run a PowerShell command through `-EncodedCommand`. This avoids the target's
 * default-shell quoting rules (cmd.exe or PowerShell) and carries the exit code
 * back without relying on a POSIX shell.
 */
function powershellWrapper(command: string, executable: string): string {
  const script = [
    `$ErrorActionPreference = 'Stop'`,
    `$ProgressPreference = 'SilentlyContinue'`,
    `Write-Output ("__OPSH_PID__=" + $PID)`,
    `try {`,
    `  & { ${command} }`,
    `  if ($null -ne $LASTEXITCODE) { exit [int]$LASTEXITCODE }`,
    `  if ($?) { exit 0 } else { exit 1 }`,
    `} catch {`,
    `  Write-Error $_`,
    `  exit 1`,
    `}`,
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return `${executable} -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
}

/** SFTP uses `/` separators even when the Windows target accepts backslashes. */
function sftpPathFor(path: string, profile: TargetProfile): string {
  return profile.platform === 'windows' ? path.replace(/\\/g, '/') : path;
}

/** Time for sudo to check the password and for the kill to finish. */
const SUDO_KILL_GRACE_MS = 5_000;
const DELETE_ENTRY_LIMIT = 10_000;
const DELETE_DEPTH_LIMIT = 32;

export class SshConnection {
  private client?: SshClient;
  private connected = false;
  private jumpClients: SshClient[] = [];
  private proxyCommand?: ProxyCommandStream;
  private lastHostKey?: HostKeyVerification;
  /** Aborted by `close()`, so a pending login and its prompts end with it. */
  private connecting?: AbortController;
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

  async connect(): Promise<void> {
    if (this.connected && this.client) return;
    await this.close();
    const connecting = new AbortController();
    this.connecting = connecting;
    try {
      await this.login(connecting.signal);
    } catch (error) {
      const proxy = this.endProxyCommand();
      // The proxy usually knows why the server was not reached.
      if (proxy?.detail && error instanceof Error && !(error instanceof SshAuthError || error instanceof SshHostKeyError)) {
        if (!error.message.includes(proxy.detail)) error.message += `${proxy.detail}`;
      }
      throw error;
    } finally {
      if (this.connecting === connecting) this.connecting = undefined;
    }
  }

  private async login(signal: AbortSignal): Promise<void> {
    const ssh2 = await loadSsh2();
    const proxies = this.host.proxyJump ? resolveProxyJump(this.host.proxyJump, this.hostMap) : [];
    let sock: any;
    // Later hops are reached through the first one, so only its command applies.
    const first = proxies[0] ?? this.host;
    if (first.proxyCommand) sock = this.proxyCommand = new ProxyCommandStream(first);
    for (const [index, proxy] of proxies.entries()) {
      const jumpClient = this.makeClient(ssh2);
      await this.connectClient(jumpClient, proxy, sock, signal);
      this.jumpClients.push(jumpClient);
      const next = proxies[index + 1] ?? this.host;
      const forwarded = new Promise((resolve, reject) => {
        jumpClient.forwardOut('127.0.0.1', 0, next.address, next.port, (error, stream) => {
          if (error) reject(error);
          else resolve(stream);
        });
      });
      sock = await abortable(forwarded, signal);
    }

    const client = this.makeClient(ssh2);
    await this.connectClient(client, this.host, sock, signal);
    this.client = client;
    this.connected = true;
    client.on('close', () => {
      this.connected = false;
      this.endProxyCommand();
      this.events.emit('close');
    });
  }

  private endProxyCommand(): ProxyCommandStream | undefined {
    const proxy = this.proxyCommand;
    this.proxyCommand = undefined;
    proxy?.destroy();
    return proxy;
  }

  private makeClient(ssh2: Ssh2): SshClient {
    return new ssh2.Client();
  }

  private async connectClient(
    client: SshClient,
    target: HostConfig,
    sock: any,
    signal: AbortSignal,
  ): Promise<void> {
    // OpenSSH looks an alias up as it is, without the port.
    const [keyHost, keyPort] = target.hostKeyAlias ? [target.hostKeyAlias, 22] : [target.address, target.port];
    const proxied = Boolean(target.hostKeyAlias || target.proxyCommand);
    const algorithms = preferKnownKeyTypes(await this.knownHosts.keyTypes(keyHost, keyPort));
    const config: ConnectConfig = {
      host: target.address,
      port: target.port,
      username: target.user,
      // connectClient runs its own timer, which pauses while the operator answers.
      readyTimeout: 0,
      keepaliveInterval: this.sshConfig.keepaliveIntervalMs,
      keepaliveCountMax: this.sshConfig.keepaliveCountMax,
      ...(sock ? { sock } : {}),
      ...(algorithms ? { algorithms } : {}),
      hostVerifier: (key: Buffer, callback: (valid: boolean) => void) => {
        void this.knownHosts
          .verify(keyHost, keyPort, key, proxied)
          .then(async (verification) => {
            this.lastHostKey = verification;
            if (verification.status === 'match') return callback(true);
            if (verification.status === 'unknown' && this.sshConfig.hostKeyPolicy === 'accept-new') {
              await this.knownHosts.trust(keyHost, keyPort, key, keyTypeFromBlob(key));
              // Trusted now, so a later login failure is not a host key failure.
              this.lastHostKey = { ...verification, status: 'match' };
              return callback(true);
            }
            callback(false);
          })
          .catch(() => callback(false));
      },
    };

    // A prompt that was cancelled or cannot be shown is not a network failure.
    // An auth error is not retried, so the prompt does not come back by itself.
    const ask = async (prompt: () => Promise<string>): Promise<string> => {
      try {
        return await abortable(prompt(), signal);
      } catch (error) {
        throw new SshAuthError(error instanceof Error ? error.message : String(error), target.name);
      }
    };

    if (target.auth.type === 'agent') {
      if (!process.env.SSH_AUTH_SOCK) {
        throw new SshAuthError(
          `opsh: ${target.name} uses ssh-agent but SSH_AUTH_SOCK is not set. Start an agent or configure a key in hosts.yaml.`,
          target.name,
        );
      }
      config.agent = process.env.SSH_AUTH_SOCK;
    } else if (target.auth.type === 'key') {
      const keyPath = expandHome(target.auth.keyPath);
      let key: Buffer;
      try {
        key = await fs.readFile(keyPath);
      } catch {
        throw new SshAuthError(`opsh: cannot read private key ${keyPath} for ${target.name}`, target.name);
      }
      config.privateKey = key;
      if (target.auth.passphraseEnv && process.env[target.auth.passphraseEnv]) {
        config.passphrase = process.env[target.auth.passphraseEnv];
      } else {
        const parsed = (await loadSsh2()).utils.parseKey(key);
        if (parsed instanceof Error && isEncryptedKeyError(parsed)) {
          config.passphrase = await ask(() => this.prompts.passphrase(target.name, keyPath, signal));
        }
      }
      // ssh2 reports a wrong passphrase like any other error, which would retry with it.
      if (config.passphrase && (await loadSsh2()).utils.parseKey(key, config.passphrase) instanceof Error) {
        throw new SshAuthError(`opsh: cannot unlock ${keyPath} for ${target.name}: wrong passphrase?`, target.name);
      }
    } else if (target.auth.type === 'password') {
      config.password = await ask(() => this.prompts.password(target.name, 'SSH password', signal));
    } else {
      config.tryKeyboard = true;
      config.password = await ask(() => this.prompts.password(target.name, 'SSH password', signal));
    }

    if (target.auth.type === 'agent') {
      config.tryKeyboard = true;
    } else if (target.auth.type === 'key') {
      config.tryKeyboard = true;
      // Answer questions only as a second factor, after the server accepted the
      // key. A rejected key must not turn into a password prompt.
      const methods = ['none', 'publickey', 'keyboard-interactive'] as const;
      let index = 0;
      config.authHandler = ((_left: unknown, partialSuccess: boolean | null) => {
        const method = methods[index++];
        return method && (method !== 'keyboard-interactive' || partialSuccess) ? method : false;
      }) as ConnectConfig['authHandler'];
    }

    // The entered password answers one password question. If the server asks
    // again, it was wrong or something else is wanted, so the operator decides.
    let password = config.password;
    const answerQuestions = async (
      name: string,
      instructions: string,
      prompts: Prompt[],
      promptSignal: AbortSignal,
    ): Promise<string[]> => {
      const answers: string[] = [];
      for (const prompt of prompts) {
        if (password !== undefined && asksForPassword(prompt)) {
          answers.push(password);
          password = undefined;
          continue;
        }
        // ssh2 does not report whether an agent key was accepted, so a password
        // question here usually means that every key was rejected.
        if (target.auth.type === 'agent' && asksForPassword(prompt)) {
          throw new Error(`opsh: authentication failed for ${target.name}: no ssh-agent key was enough and the server asks for a password.`);
        }
        const question = [name, instructions, prompt.prompt]
          .flatMap((part) => part.split(/\r\n|\r|\n/))
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-MAX_CHALLENGE_LINES)
          .join('\n')
          .slice(-MAX_CHALLENGE_CHARS);
        answers.push(await this.prompts.challenge(target.name, question, promptSignal));
      }
      return answers;
    };

    // An abort during the steps above fired before the listener below exists.
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const prompting = new AbortController();
      const startTimer = (): void => {
        clearTimeout(timer);
        timer = setTimeout(
          () => finish(new Error('Timed out while waiting for handshake')),
          this.sshConfig.connectTimeoutMs,
        );
      };
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) {
          reject(error);
          client.destroy();
        } else resolve();
      };
      const onReady = (): void => finish();
      const onError = (error: Error & { level?: string }): void => {
        const hostKeyFailure = this.lastHostKey && this.lastHostKey.status !== 'match';
        if (hostKeyFailure) {
          finish(new SshHostKeyError(hostKeyErrorMessage(this.lastHostKey!)));
          return;
        }
        // A proxy command can fail with its own authentication message.
        const fromSocket = error.level === 'client-socket';
        if (error.level === 'client-authentication' || (!fromSocket && /authentication methods failed|authentication failed/i.test(error.message))) {
          finish(new SshAuthError(`opsh: authentication failed for ${target.name} (${target.user}@${target.address}:${target.port}).`, target.name));
          return;
        }
        finish(error);
      };
      const onClose = (): void => finish(new Error('opsh: connection closed before login finished'));
      const onAbort = (): void => finish(new Error('opsh: connection cancelled'));
      const onQuestions = (
        name: string,
        instructions: string,
        _lang: string,
        prompts: Prompt[],
        answer: (answers: string[]) => void,
      ): void => {
        clearTimeout(timer);
        answerQuestions(name, instructions, prompts, prompting.signal).then(
          (answers) => {
            if (settled) return;
            startTimer();
            answer(answers);
          },
          // An auth error is not retried, so a cancelled prompt does not come back.
          (error: unknown) => finish(new SshAuthError(error instanceof Error ? error.message : String(error), target.name)),
        );
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        prompting.abort();
        client.removeListener('close', onClose);
        client.removeListener('keyboard-interactive', onQuestions);
        client.removeListener('ready', onReady);
        signal.removeEventListener('abort', onAbort);
      };
      client.once('ready', onReady);
      // Stays attached after login: a reset or keepalive failure emits 'error',
      // which would end the process without a listener. 'close' then reconnects.
      client.on('error', onError);
      client.once('close', onClose);
      client.on('keyboard-interactive', onQuestions);
      signal.addEventListener('abort', onAbort, { once: true });
      startTimer();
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

    const profile = resolveTargetProfile(this.host);
    if (options.sudo && profile.family !== 'posix') {
      throw new Error(`opsh: sudo is not supported on ${profile.platform} with the ${profile.shell} shell`);
    }
    const isVendor = profile.family === 'vendor';
    const isPowerShell = profile.shell === 'powershell';
    const usesSetsid = profile.platform === 'linux' && profile.family === 'posix';
    let markerRequired = !isVendor;
    if (isVendor) {
      // Vendor CLIs have no shell, PID marker, or process group. The channel is
      // the unit of cancellation; a timeout closes it.
      markerConsumed = true;
    }

    const encodedCommand = shellQuote(command);
    // The remote shell is normally a process-group leader, which makes
    // `setsid` fork and return 0 to sshd before the command finishes. Run it
    // from a child shell that is not a leader, then wait for the session leader
    // so the command's exit status reaches the channel.
    const insideSession = `printf "__OPSH_PID__=%s\\n" "$$"; exec sh -c "$1"`;
    // The no-op makes the shell fork `setsid` instead of exec'ing it. On
    // platforms without util-linux `setsid`, run the child directly and use the
    // portable child/process kill fallback below.
    const session = usesSetsid
      ? `:; setsid sh -c ${shellQuote(insideSession)} sh "$1"; exit $?`
      : `:; sh -c ${shellQuote(insideSession)} sh "$1"; exit $?`;
    const wrapper = `sh -c ${shellQuote(session)} sh ${encodedCommand}`;
    const remote = isVendor
      ? command
      : isPowerShell
        ? powershellWrapper(command, profile.platform === 'windows' ? 'powershell.exe' : 'pwsh')
        : options.sudo
          ? `${sudoPrefix(options.sudo)} ${wrapper}`
          : wrapper;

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
      if (!markerRequired) {
        // Vendor CLI: closing the channel is the only portable stop.
        stream?.close();
        return;
      }
      if (!markerPid || done) return;
      remoteKilled = true;
      const killedPid = markerPid;
      if (isPowerShell) {
        client.exec(`taskkill /PID ${killedPid} /T /F`, (error, killStream) => {
          if (error) return;
          killStream.on('close', () => undefined);
          killStream.resume();
        });
        return;
      }
      // The login user may not signal a root process, so a sudo command is killed through sudo.
      const script = `sh -c ${shellQuote(killScript(killedPid, profile.platform))}`;
      const { sudo } = options;
      client.exec(sudo ? `${sudoPrefix(sudo)} ${script}` : script, (error, killStream) => {
        if (error) return;
        let killed = false;
        killStream.on('exit', (code: number | null) => {
          killed = code === 0;
        });
        killStream.on('close', () => {
          if (killed || done) return;
          remoteKilled = false;
          const notice = '\nopsh: could not kill the command; it may still be running on the host.\n';
          stderr.append(notice);
          options.onStderr?.(notice);
          stream?.close();
          finalize();
        });
        killStream.resume();
        killStream.stderr.resume();
        killStream.end(sudo?.password === undefined ? undefined : `${sudo.password}\n`);
      });
    };

    const requestStop = (reason: RunStopReason = 'killed'): void => {
      if (done) return;
      if (!stopReason) stopReason = reason;
      if (!markerRequired) {
        // No pid marker: close the channel and finalize on its close.
        if (stopReason === 'timeout') timedOut = true;
        if (stream) stream.close();
        else finalize();
        return;
      }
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
      // kill to land and the channel to close on its own. A sudo kill always
      // gets one: closing the connection before sudo reads its password would
      // leave the command running.
      closeTimer = setTimeout(
        () => {
          stream?.close();
          finalize();
        },
        options.sudo ? SUDO_KILL_GRACE_MS : stopReason === 'cancelled' ? 0 : 1500,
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
      if (options.sudo?.password !== undefined) {
        channel.write(`${options.sudo.password}\n`);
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

  async readFile(path: string, maxBytes: number, timeoutMs = 30_000, offset = 0): Promise<{
    content: string;
    truncated: boolean;
    size: number;
    mode?: number;
    uid?: number;
    gid?: number;
    mtimeMs?: number;
  }> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    const profile = resolveTargetProfile(this.host);
    const target = sftpPathFor(path, profile);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`opsh: read_file timed out on ${this.host.name}`)), timeoutMs);
      this.client!.sftp((error, sftp) => {
        if (error) {
          clearTimeout(timer);
          reject(error);
          return;
        }
        sftp.open(target, 'r', (openError, handle) => {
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
            const start = Math.max(0, Math.floor(offset));
            const length = Math.min(Math.max(0, size - start), maxBytes);
            const buffer = Buffer.alloc(length);
            const done = (content: string): void => {
              clearTimeout(timer);
              sftp.close(handle, () => sftp.end());
              resolve({
                content,
                truncated: start + length < size,
                size,
                ...(profile.supportsPosixMetadata
                  ? {
                      mode: Number(stats.mode) & 0o777,
                      uid: Number(stats.uid),
                      gid: Number(stats.gid),
                      mtimeMs: Number(stats.mtime) * 1000,
                    }
                  : {}),
              });
            };
            if (length === 0) return done('');
            sftp.read(handle, buffer, 0, length, start, (readError, bytesRead) => {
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

  /** Read a whole text file through sudo; undefined when it does not exist. */
  async readFileWithSudo(
    path: string,
    maxBytes: number,
    sudo: SudoAccess,
    timeoutMs = 30_000,
  ): Promise<SudoFile | undefined> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    return readFileWithSudo(this.client, path, { host: this.host.name, sudo, maxBytes, timeoutMs });
  }

  async writeFile(path: string, content: string, mode = 0o644, timeoutMs = 30_000): Promise<void> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    const profile = resolveTargetProfile(this.host);
    const target = sftpPathFor(path, profile);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`opsh: write_file timed out on ${this.host.name}`)), timeoutMs);
      this.client!.sftp((error, sftp) => {
        if (error) {
          clearTimeout(timer);
          reject(error);
          return;
        }
        const data = Buffer.from(content, 'utf8');
        sftp.writeFile(target, data, { mode }, (writeError) => {
          if (writeError) {
            clearTimeout(timer);
            sftp.end();
            reject(writeError);
            return;
          }
          if (!profile.supportsPosixMetadata) {
            clearTimeout(timer);
            sftp.end();
            resolve();
            return;
          }
          sftp.chmod(target, mode, (chmodError) => {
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
      sudo?: SudoAccess;
    },
  ): Promise<{ backupPath?: string }> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    const profile = resolveTargetProfile(this.host);
    const targetPath = sftpPathFor(path, profile);
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (options.sudo) {
      const { mode, expected, sudo } = options;
      return writeFileWithSudo(this.client, path, content, { host: this.host.name, sudo, mode, expected, timeoutMs });
    }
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
    const tempPath = `${targetPath}.opsh.${token}.tmp`;
    const backupPath = `${targetPath}.opsh.bak`;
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
      if (
        profile.supportsPosixMetadata &&
        ((current.mode ?? options.expected.mode) & 0o777) !== (options.expected.mode & 0o777)
      ) {
        throw new Error(`opsh: ${path} mode changed on ${this.host.name} during approval`);
      }
      if (
        profile.supportsPosixMetadata &&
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
      if (!profile.supportsPosixMetadata) return;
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
        previous = await lstat(targetPath);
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
      if (profile.supportsPosixMetadata) await chmod(tempPath, options.mode);
      await preserveMetadata(tempPath, options.mode);
      await fsync(tempPath).catch(() => {});
      if (previous) await matchesApproved();
      if (cancelled) throw new Error(`opsh: write_file timed out on ${this.host.name}`);

      if (previous) {
        await renameOver(sftp, tempPath, targetPath, token);
      } else {
        await rename(tempPath, targetPath);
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

  /** Size and modification time of a regular file. */
  async statFile(path: string, limits: TransferLimits): Promise<RemoteFileStat> {
    const sftp = await this.openSftp(limits.idleTimeoutMs);
    return statOverSftp(sftp, sftpPathFor(path, resolveTargetProfile(this.host)), limits);
  }

  /** Stream any file to the host and replace the target atomically. */
  async uploadFile(
    path: string,
    source: AsyncIterable<Buffer>,
    options: UploadOptions,
  ): Promise<{ backupPath?: string }> {
    const profile = resolveTargetProfile(this.host);
    const sftp = await this.openSftp(options.idleTimeoutMs);
    const token = `${process.pid}.${randomBytes(4).toString('hex')}`;
    return uploadOverSftp(sftp, sftpPathFor(path, profile), source, token, profile.supportsPosixMetadata, options);
  }

  /** Stream the approved size of any remote file into `write`. */
  async downloadFile(
    path: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    limits: TransferLimits,
  ): Promise<{ changed: boolean }> {
    const sftp = await this.openSftp(limits.idleTimeoutMs);
    return downloadOverSftp(sftp, sftpPathFor(path, resolveTargetProfile(this.host)), approved, write, limits);
  }

  /** Open an SFTP session with a bounded wait. */
  private async openSftp(timeoutMs: number): Promise<SFTPWrapper> {    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`opsh: SFTP open timed out on ${this.host.name}`)),
        timeoutMs,
      );
      this.client!.sftp((error, session) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(session);
      });
    });
  }

  async listDirectory(path: string, timeoutMs = 30_000): Promise<RemoteDirectoryEntry[]> {
    const profile = resolveTargetProfile(this.host);
    const target = sftpPathFor(path, profile);
    const sftp = await this.openSftp(timeoutMs);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sftp.end();
        reject(new Error(`opsh: list_files timed out on ${this.host.name}`));
      }, timeoutMs);
      sftp.readdir(target, (error, entries) => {
        clearTimeout(timer);
        sftp.end();
        if (error) {
          reject(error);
          return;
        }
        resolve(
          entries.map((entry) => ({
            name: entry.filename,
            longname: entry.longname,
            size: Number(entry.attrs.size),
            ...(profile.supportsPosixMetadata
              ? {
                  mode: Number(entry.attrs.mode) & 0o777,
                  uid: Number(entry.attrs.uid),
                  gid: Number(entry.attrs.gid),
                }
              : {}),
            ...(Number(entry.attrs.mtime) > 0
              ? { mtimeMs: Number(entry.attrs.mtime) * 1000 }
              : {}),
            isDirectory: entry.attrs.isDirectory(),
            isSymbolicLink: entry.attrs.isSymbolicLink(),
          })),
        );
      });
    });
  }

  async deletePath(path: string, recursive: boolean, timeoutMs = 30_000): Promise<void> {
    const profile = resolveTargetProfile(this.host);
    const target = sftpPathFor(path, profile);
    const sftp = await this.openSftp(timeoutMs);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const callVoid = (run: (done: (error?: Error | null) => void) => void): Promise<void> =>
      new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
    const lstat = (entry: string): Promise<Stats> =>
      new Promise((resolve, reject) =>
        sftp.lstat(entry, (error, stats) => (error ? reject(error) : resolve(stats))),
      );
    const readdir = (entry: string): Promise<Array<{ filename: string; attrs: Stats }>> =>
      new Promise((resolve, reject) =>
        sftp.readdir(entry, (error, entries) => (error ? reject(error) : resolve(entries))),
      );
    const unlink = (entry: string): Promise<void> => callVoid((done) => sftp.unlink(entry, done));
    const rmdir = (entry: string): Promise<void> => callVoid((done) => sftp.rmdir(entry, done));

    let visited = 0;
    const remove = async (entry: string, stats: Stats, depth: number): Promise<void> => {
      if (timedOut) throw new Error(`opsh: delete_file timed out on ${this.host.name}`);
      // Symlinks are removed, never followed, so a recursive delete cannot
      // escape the path the operator approved.
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        await unlink(entry);
        return;
      }
      if (!recursive) {
        await rmdir(entry);
        return;
      }
      if (depth >= DELETE_DEPTH_LIMIT) {
        throw new Error(`opsh: refusing to delete deeper than ${DELETE_DEPTH_LIMIT} levels below ${path}`);
      }
      const entries = await readdir(entry);
      const base = entry.replace(/\/+$/, '');
      for (const child of entries) {
        if (child.filename === '.' || child.filename === '..') continue;
        if (++visited > DELETE_ENTRY_LIMIT) {
          throw new Error(`opsh: refusing to delete more than ${DELETE_ENTRY_LIMIT} entries below ${path}`);
        }
        const childPath = `${base}/${child.filename}`;
        if (child.attrs.isSymbolicLink() || !child.attrs.isDirectory()) {
          await unlink(childPath);
        } else {
          await remove(childPath, child.attrs, depth + 1);
        }
      }
      await rmdir(entry);
    };

    const work = (async (): Promise<void> => {
      let stats: Stats;
      try {
        stats = await lstat(target);
      } catch (error) {
        if (isMissingFileError(error)) return;
        throw error;
      }
      await remove(target, stats, 0);
    })();
    work.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        sftp.end();
        reject(new Error(`opsh: delete_file timed out on ${this.host.name}`));
      }, timeoutMs);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      sftp.end();
    }
  }

  async movePath(from: string, to: string, timeoutMs = 30_000): Promise<void> {
    const profile = resolveTargetProfile(this.host);
    const source = sftpPathFor(from, profile);
    const destination = sftpPathFor(to, profile);
    const sftp = await this.openSftp(timeoutMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const callVoid = (run: (done: (error?: Error | null) => void) => void): Promise<void> =>
      new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
    const lstat = (entry: string): Promise<Stats> =>
      new Promise((resolve, reject) =>
        sftp.lstat(entry, (error, stats) => (error ? reject(error) : resolve(stats))),
      );
    const rename = (a: string, b: string): Promise<void> => callVoid((done) => sftp.rename(a, b, done));

    // Plain SFTP rename refuses an existing destination, unlike the OpenSSH
    // posix-rename extension. The check first gives a readable reason.
    const work = (async (): Promise<void> => {
      try {
        await lstat(destination);
      } catch (error) {
        if (!isMissingFileError(error)) throw error;
        await rename(source, destination);
        return;
      }
      throw new Error(`opsh: destination already exists: ${to}`);
    })();
    work.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        sftp.end();
        reject(new Error(`opsh: move_file timed out on ${this.host.name}`));
      }, timeoutMs);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      sftp.end();
    }
  }

  async makeDirectory(path: string, recursive: boolean, timeoutMs = 30_000): Promise<void> {
    const profile = resolveTargetProfile(this.host);
    const target = sftpPathFor(path, profile);
    const sftp = await this.openSftp(timeoutMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const callVoid = (run: (done: (error?: Error | null) => void) => void): Promise<void> =>
      new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
    const mkdir = (entry: string): Promise<void> => callVoid((done) => sftp.mkdir(entry, done));
    const lstat = (entry: string): Promise<Stats> =>
      new Promise((resolve, reject) =>
        sftp.lstat(entry, (error, stats) => (error ? reject(error) : resolve(stats))),
      );

    const work = (async (): Promise<void> => {
      if (!recursive) {
        await mkdir(target);
        return;
      }
      const parts = target.split('/').filter(Boolean);
      let current = target.startsWith('/') ? '/' : '';
      for (const [index, part] of parts.entries()) {
        if (index === 0 && /^[A-Za-z]:$/.test(part)) {
          current = part;
          continue;
        }
        current = current === '/' ? `/${part}` : current ? `${current}/${part}` : part;
        try {
          await mkdir(current);
        } catch (error) {
          let existing: Stats;
          try {
            existing = await lstat(current);
          } catch {
            throw error;
          }
          if (!existing.isDirectory()) throw error;
        }
      }
    })();
    work.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        sftp.end();
        reject(new Error(`opsh: mkdir timed out on ${this.host.name}`));
      }, timeoutMs);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      sftp.end();
    }
  }

  /**
   * Operator-only capability probe. It sends fixed, read-only commands through
   * a raw SSH channel, not the profile wrapper, because the point is to learn
   * which wrapper to use. It is used by `opsh hosts detect`, never by the agent.
   */
  async probePlatform(timeoutMs = 10_000): Promise<TargetPlatform | undefined> {
    if (!this.client || !this.connected) throw new Error(`opsh: ${this.host.name} is not connected`);

    const run = (command: string): Promise<{ stdout: string; stderr: string; exitCode: number | null }> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`opsh: platform probe timed out on ${this.host.name}`)),
          timeoutMs,
        );
        this.client!.exec(command, (error, channel) => {
          if (error) {
            clearTimeout(timer);
            reject(error);
            return;
          }
          let stdout = '';
          let stderr = '';
          let exitCode: number | null = null;
          channel.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8');
          });
          channel.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString('utf8');
          });
          channel.on('exit', (code: number | null) => {
            exitCode = code;
          });
          channel.on('close', () => {
            clearTimeout(timer);
            resolve({ stdout, stderr, exitCode });
          });
          channel.on('error', (streamError: Error) => {
            clearTimeout(timer);
            reject(streamError);
          });
          channel.end();
        });
      });

    const uname = await run('uname -s').catch(() => undefined);
    const unameText = uname?.stdout.trim() ?? '';
    if (/^Linux$/i.test(unameText)) return 'linux';
    if (/^Darwin$/i.test(unameText)) return 'darwin';
    if (/^FreeBSD$/i.test(unameText)) return 'freebsd';
    if (/^VMkernel$/i.test(unameText)) return 'esxi';

    const ver = await run('cmd /c ver').catch(() => undefined);
    if (/Microsoft Windows/i.test(ver?.stdout ?? '')) return 'windows';

    const windowsPowerShell = await run(
      'powershell.exe -NoProfile -NonInteractive -Command "[System.Environment]::OSVersion.Platform"',
    ).catch(() => undefined);
    let platformText = windowsPowerShell?.stdout.trim() ?? '';
    if (!/^(?:Win32NT|Unix)$/i.test(platformText)) {
      const pwsh = await run(
        'pwsh -NoProfile -NonInteractive -Command "[System.Environment]::OSVersion.Platform"',
      ).catch(() => undefined);
      platformText = pwsh?.stdout.trim() ?? '';
    }
    if (/^Win32NT$/i.test(platformText)) return 'windows';
    if (/^Unix$/i.test(platformText)) return 'linux';

    return undefined;
  }

  async close(): Promise<void> {
    this.connecting?.abort(new Error('opsh: connection cancelled'));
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
    this.endProxyCommand();
  }
}
