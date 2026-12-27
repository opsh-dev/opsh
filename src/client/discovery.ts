import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { daemonLockHolder, daemonLogPath, readRegistration } from '../protocol/registration.js';
import { isProcessAlive } from '../util/process.js';
import { probeDaemon } from '../protocol/health.js';
import { OPSH_VERSION } from '../config/defaults.js';
import { PROTOCOL_VERSION, type ClientKind, type DaemonRegistration } from '../protocol/types.js';
import { DaemonClient, clientIdentity, protocolMismatch } from './client.js';

/** How long `ensureDaemon` waits for a freshly spawned daemon to answer. */
const START_TIMEOUT_MS = 15_000;

export class DaemonUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DaemonUnavailableError';
  }
}

/** A registration whose process is alive, or `undefined`. */
export async function liveRegistration(): Promise<DaemonRegistration | undefined> {
  const registration = await readRegistration();
  if (!registration || !isProcessAlive(registration.pid)) return undefined;
  return registration;
}

/** A note when the daemon still runs another opsh release, as after an upgrade. */
export function versionSkew(registration: DaemonRegistration): string | undefined {
  if (registration.version === OPSH_VERSION) return undefined;
  return `opsh: the running daemon is opsh ${registration.version}; this is opsh ${OPSH_VERSION}. Run "opsh daemon restart --wait" to replace it once its active runs finish.`;
}

/**
 * Find and probe the running daemon, or return `undefined` when none answers.
 * A daemon from a different opsh release is reported as an error so the
 * caller can tell the operator to restart it.
 */
export async function findDaemon(kind: ClientKind, timeoutMs = 2_000): Promise<DaemonClient | undefined> {
  const registration = await liveRegistration();
  if (!registration) return undefined;
  if (registration.protocol !== PROTOCOL_VERSION) {
    throw new DaemonUnavailableError(protocolMismatch(registration, registration.protocol));
  }
  const info = await probeDaemon(registration, timeoutMs);
  if (!info) return undefined;
  if (info.protocol !== PROTOCOL_VERSION) {
    throw new DaemonUnavailableError(protocolMismatch(registration, info.protocol));
  }
  return DaemonClient.connect(registration, clientIdentity(kind), timeoutMs);
}

/**
 * Arguments that re-run this opsh: the compiled binary needs none, while a
 * Node or tsx build needs its loader flags and entry script.
 */
export function selfCommand(): { command: string; args: string[] } {
  const script = process.argv[1] ?? '';
  const compiled = script.startsWith('/$bunfs/') || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(script) || script === '';
  return {
    command: process.execPath,
    args: compiled ? [] : [...process.execArgv, script],
  };
}

/**
 * The server a TUI or `opsh exec` sends its tasks to: the user's shared
 * background daemon, or a private server inside this process that stops
 * with it. Every task runs in one of them, through the same protocol.
 */
export interface TaskServer {
  client: DaemonClient;
  shared: boolean;
  /** Disconnect. A private server is stopped first, cancelling its runs. */
  close(): Promise<void>;
}

/** Start `opsh daemon serve` in the background, detached from this terminal. */
export function spawnDaemon(): ChildProcess {
  const { command, args } = selfCommand();
  const child = spawn(command, [...args, 'daemon', 'serve'], {
    cwd: os.homedir(),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  return child;
}

/** The last line of the daemon log, where `serve` records why it could not start. */
async function lastLogLine(): Promise<string | undefined> {
  try {
    const lines = (await fs.readFile(daemonLogPath(), 'utf8')).trimEnd().split('\n');
    return lines.at(-1)?.replace(/^\S+ /, '');
  } catch {
    return undefined;
  }
}

/** Connect to the daemon, starting one if none is running. */
export async function ensureDaemon(kind: ClientKind): Promise<DaemonClient> {
  const existing = await findDaemon(kind);
  if (existing) return existing;
  const child = spawnDaemon();
  let exited: number | null | undefined;
  child.once('exit', (code) => {
    exited = code;
  });
  child.once('error', () => {
    exited = -1;
  });
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (exited !== undefined) {
      // Another start may have won the race; use that daemon if it is up.
      const winner = await findDaemon(kind).catch(() => undefined);
      if (winner) return winner;
      // ... or it may still be booting while holding the startup lock.
      const holder = await daemonLockHolder();
      if (holder !== undefined && isProcessAlive(holder)) continue;
      const reason = await lastLogLine();
      throw new DaemonUnavailableError(
        `opsh: the daemon could not start${reason ? `: ${reason.replace(/^(start failed: )?(opsh: )?/, '')}` : ''}. See ${daemonLogPath()}.`,
      );
    }
    const client = await findDaemon(kind).catch((error: unknown) => {
      if (error instanceof DaemonUnavailableError) throw error;
      return undefined;
    });
    if (client) return client;
  }
  throw new DaemonUnavailableError(
    `opsh: the daemon did not start within ${START_TIMEOUT_MS / 1000}s; see "opsh daemon status" and the daemon log.`,
  );
}
