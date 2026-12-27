import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import process from 'node:process';
import { Duplex } from 'node:stream';
import { expandTokens } from '../config/sshConfig.js';
import type { HostConfig } from '../config/types.js';
import { terminalSafe } from '../util/terminalText.js';

const MAX_STDERR_CHARS = 500;
/** How long a proxy may take to exit after its output ended, or after SIGTERM. */
const EXIT_GRACE_MS = 1_000;

/**
 * Values that may be placed in a shell command. A jump such as
 * `$(cmd)@bastion` in a project file could otherwise run a command through the
 * operator's own `proxyCommand`, and a leading dash would become an option.
 */
const SAFE_VALUE = /^[A-Za-z0-9_.:@+][A-Za-z0-9_.:@+-]*$/;

/** Expand `%h`, `%n`, `%p`, `%r`, and `%%`, the tokens OpenSSH accepts here. */
export function expandProxyCommand(host: HostConfig): string {
  const { proxyCommand = '' } = host;
  const tokens = { h: host.address, n: host.name, p: String(host.port), r: host.user };
  for (const [, token] of proxyCommand.matchAll(/%(.?)/g)) {
    const value = tokens[token as keyof typeof tokens];
    if (value !== undefined && !SAFE_VALUE.test(value)) {
      throw new Error(
        `opsh: refusing to run the proxyCommand of ${host.name}: %${token} is ${JSON.stringify(value)}, which is not safe in a shell command.`,
      );
    }
  }
  const command = expandTokens(proxyCommand, tokens);
  if (command === undefined) {
    throw new Error(`opsh: the proxyCommand of ${host.name} uses an unknown token; use %h, %n, %p, %r, or %%.`);
  }
  return command;
}

function start(command: string): ChildProcess {
  const options = {
    // Never the workspace: a relative program must not resolve inside a project.
    cwd: os.homedir(),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  } as const satisfies Parameters<typeof spawn>[2];
  if (process.platform === 'win32') return spawn(command, { ...options, shell: true });
  // Its own session, so it cannot draw on or read from the TUI's terminal, and
  // so the helpers it starts can be stopped with it.
  return spawn(process.env.SHELL || '/bin/sh', ['-c', `exec ${command}`], { ...options, detached: true });
}

/**
 * The connection to a host made by its `proxyCommand`: a local process whose
 * standard input and output carry the SSH traffic. Destroying the stream ends
 * the process.
 */
export class ProxyCommandStream extends Duplex {
  private readonly child: ChildProcess;
  private stderr = '';
  private exited = false;
  private failure?: string;

  constructor(private readonly host: HostConfig) {
    super();
    this.child = start(expandProxyCommand(host));
    const { stdin, stdout, stderr } = this.child;
    stdout!.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) stdout!.pause();
    });
    stderr!.on('data', (chunk: Buffer) => {
      this.stderr = `${this.stderr}${chunk.toString('utf8')}`.slice(-MAX_STDERR_CHARS);
    });
    // The exit status explains a broken pipe better than the write error does.
    stdin!.on('error', () => undefined);
    this.child.once('error', (error) => {
      this.exited = true;
      this.destroy(new Error(`opsh: could not start the proxyCommand of ${host.name}: ${error.message}`));
    });
    this.child.once('exit', (code, signal) => {
      this.exited = true;
      if (code !== 0) this.failure = signal ? `was ended by ${signal}` : `exited with code ${code}`;
    });
    stdout!.once('end', () => void this.finish());
  }

  /** What the command wrote to standard error, formatted to follow a message. */
  get detail(): string {
    const text = terminalSafe(this.stderr).trim();
    return text ? `\n${text}` : '';
  }

  private async finish(): Promise<void> {
    const deadline = Date.now() + EXIT_GRACE_MS;
    while (!this.exited && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    if (this.destroyed) return;
    // Let the last standard error output arrive before it is quoted.
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (this.failure) this.destroy(new Error(`opsh: the proxyCommand of ${this.host.name} ${this.failure}${this.detail}`));
    else this.push(null);
  }

  override _read(): void {
    this.child.stdout!.resume();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const { stdin } = this.child;
    if (!stdin!.writable || stdin!.write(chunk)) callback();
    else {
      const done = (): void => {
        stdin!.off('drain', done);
        stdin!.off('close', done);
        callback();
      };
      stdin!.on('drain', done);
      stdin!.on('close', done);
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.child.stdin!.end();
    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.child.stdin!.destroy();
    this.child.stdout!.destroy();
    this.child.stderr!.destroy();
    this.stop('SIGTERM');
    if (!this.exited) setTimeout(() => this.stop('SIGKILL'), EXIT_GRACE_MS).unref();
    callback(error);
  }

  private stop(signal: NodeJS.Signals): void {
    const { pid } = this.child;
    if (pid === undefined || this.exited) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch {
      // It exited meanwhile.
    }
  }
}
