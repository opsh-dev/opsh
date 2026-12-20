import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import type { DaemonClient } from '../../client/client.js';
import { DaemonUnavailableError, ensureDaemon, findDaemon, liveRegistration } from '../../client/discovery.js';
import { basicAuth } from '../../protocol/auth.js';
import { probeDaemon } from '../../protocol/health.js';
import { clearRegistration, daemonLogPath, ensurePrivateDir } from '../../protocol/registration.js';
import { requestHttp } from '../../protocol/transport.js';
import {
  headlessResultRecord,
  headlessStartedRecord,
  serializeHeadlessRecord,
} from '../../protocol/headless.js';
import { PROTOCOL_VERSION, type DaemonRegistration, type RunInfo } from '../../protocol/types.js';
import { loadConfig } from '../../config/loader.js';
import { Redactor } from '../../safety/redaction.js';
import { isProcessAlive } from '../../util/process.js';
import { fail } from '../../startup.js';
import { parseArgs } from '../args.js';
import { exitCodeFor, followRun, resultSeqAfter } from '../daemonRun.js';

const USAGE = `Usage:
  opsh daemon start            start the background daemon
  opsh daemon stop [--force]   stop it; --force cancels active runs
  opsh daemon status [--json]  show whether it runs, its pid, clients, and active runs
  opsh daemon list [--all] [--json]
                               list active runs (--all includes finished ones)
  opsh daemon follow <run-id> [--json] [--no-input]
                               replay and stream a run; answer its approvals here
  opsh daemon cancel <run-id>  cancel a run
  opsh daemon serve            run the daemon in the foreground`;

export async function cmdDaemon(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'serve':
      return serve();
    case 'start':
      return start();
    case 'stop':
      return stop(rest);
    case 'status':
    case undefined:
      return status(rest);
    case 'list':
    case 'ls':
      return list(rest);
    case 'follow':
      return follow(rest);
    case 'cancel':
      return cancel(rest);
    case 'help':
    case '--help':
      process.stdout.write(`${USAGE}\n`);
      return;
    default:
      fail(`opsh: unknown daemon subcommand "${sub}".\n${USAGE}`);
  }
}

async function serve(): Promise<void> {
  const { startDaemon } = await import('../../server/daemon.js');
  let daemon;
  try {
    daemon = await startDaemon({ installSignalHandlers: true, logToStderr: Boolean(process.stderr.isTTY) });
  } catch (error) {
    // A background start has no terminal: leave the reason where clients look.
    await recordStartFailure((error as Error).message);
    fail((error as Error).message);
  }
  if (process.stderr.isTTY) {
    process.stderr.write(`opsh daemon listening on ${daemon.registration.url} (pid ${process.pid}); Ctrl+C stops it\n`);
  }
  await daemon.closed;
  process.exit(0);
}

async function recordStartFailure(message: string): Promise<void> {
  try {
    await ensurePrivateDir(path.dirname(daemonLogPath()));
    const line = message.split('\n').map((part) => part.trim()).filter(Boolean).join(' ');
    await fs.appendFile(daemonLogPath(), `${new Date().toISOString()} start failed: ${line}\n`, { mode: 0o600 });
  } catch {
    // The directory itself may be the problem; the message still reaches stderr.
  }
}

async function connected(): Promise<DaemonClient> {
  let client: DaemonClient | undefined;
  try {
    client = await findDaemon('cli');
  } catch (error) {
    fail((error as Error).message);
  }
  if (!client) fail('opsh: the daemon is not running. Start it with "opsh daemon start".');
  return client;
}

async function start(): Promise<void> {
  const running = await findDaemon('cli');
  if (running) {
    const pid = running.registration.pid;
    running.close();
    process.stdout.write(`opsh daemon is already running (pid ${pid})\n`);
    return;
  }
  let client: DaemonClient;
  try {
    client = await ensureDaemon('cli');
  } catch (error) {
    if (error instanceof DaemonUnavailableError) fail(`${error.message}\nLog: ${daemonLogPath()}`);
    throw error;
  }
  const info = await client.request('daemon.info', {});
  client.close();
  process.stdout.write(`opsh daemon started (pid ${info.pid}, ${info.url})\n`);
}

const STOP_TIMEOUT_MS = 20_000;

async function stop(args: string[]): Promise<void> {
  const { flags } = parseArgs(args);
  const force = flags.has('force');
  const registration = await liveRegistration();
  if (!registration) {
    process.stdout.write('opsh daemon is not running\n');
    return;
  }
  if (registration.protocol !== PROTOCOL_VERSION) {
    await stopIncompatible(registration, force);
    return;
  }
  const client = await connected();
  try {
    await client.request('daemon.stop', { force });
  } catch (error) {
    client.close();
    fail(`opsh: ${(error as Error).message}`);
  }
  client.close();
  if (!(await waitForStop(registration.pid))) {
    fail(`opsh: the daemon did not stop within ${STOP_TIMEOUT_MS / 1_000}s. See ${daemonLogPath()}.`);
  }
  process.stdout.write(`opsh daemon stopped (pid ${registration.pid})\n`);
}

/**
 * A daemon from another protocol cannot be asked to stop through the current
 * client. After verifying that the registered pid really answers as this
 * daemon, try the HTTP stop route, then fall back to SIGTERM. Active runs are
 * cancelled, so `--force` is required.
 */
async function stopIncompatible(registration: DaemonRegistration, force: boolean): Promise<void> {
  if (!force) {
    fail(
      `opsh: the running daemon (pid ${registration.pid}, opsh ${registration.version}) speaks protocol ${registration.protocol}; this opsh speaks ${PROTOCOL_VERSION}. Stop it with "opsh daemon stop --force" (this cancels active runs).`,
    );
  }
  const info = await probeDaemon(registration, 1_000);
  if (!info || info.pid !== registration.pid) {
    fail(
      `opsh: could not verify the daemon at ${registration.url} (pid ${registration.pid}); stop it manually with "kill ${registration.pid}" if you are sure.`,
    );
  }
  process.stdout.write(
    `opsh: stopping an incompatible daemon (pid ${registration.pid}); active runs will be cancelled\n`,
  );
  if (!(await requestCompatibleStop(registration))) {
    try {
      process.kill(registration.pid, 'SIGTERM');
    } catch (error) {
      fail(`opsh: could not signal daemon pid ${registration.pid}: ${(error as Error).message}`);
    }
  }
  if (!(await waitForStop(registration.pid))) {
    fail(`opsh: daemon pid ${registration.pid} did not stop within ${STOP_TIMEOUT_MS / 1_000}s.`);
  }
  await clearRegistration(registration.pid).catch(() => {});
  process.stdout.write(`opsh daemon stopped (pid ${registration.pid})\n`);
}

/** Ask an HTTP daemon to stop even though this client speaks another protocol. */
async function requestCompatibleStop(registration: DaemonRegistration): Promise<boolean> {
  try {
    const result = await requestHttp(new URL('/api/daemon/stop', registration.url).toString(), {
      method: 'POST',
      headers: {
        authorization: basicAuth(registration.password),
        'content-type': 'application/json',
      },
      body: { force: true },
      timeoutMs: 5_000,
    });
    return result.status >= 200 && result.status < 300;
  } catch {
    return false;
  }
}

async function waitForStop(pid: number): Promise<boolean> {
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isProcessAlive(pid);
}

function age(since: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000));
  if (seconds < 120) return `${seconds}s`;
  if (seconds < 7_200) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3_600)}h`;
}

async function status(args: string[]): Promise<void> {
  const { flags } = parseArgs(args);
  const json = flags.has('json');
  let client: DaemonClient | undefined;
  try {
    client = await findDaemon('cli');
  } catch (error) {
    fail((error as Error).message);
  }
  if (!client) {
    if (json) process.stdout.write(`${JSON.stringify({ running: false })}\n`);
    else process.stdout.write('opsh daemon is not running\n');
    process.exitCode = 1;
    return;
  }
  const info = await client.request('daemon.info', {});
  client.close();
  if (json) {
    process.stdout.write(`${JSON.stringify({ running: true, ...info })}\n`);
    return;
  }
  process.stdout.write(
    [
      `opsh daemon running: pid ${info.pid}, opsh ${info.version}, up ${age(info.startedAt)}`,
      `url: ${info.url}`,
      `log: ${daemonLogPath()}`,
      `clients: ${info.clients}`,
      `active runs: ${info.runs.length}`,
      ...info.runs.map(runLine),
    ].join('\n') + '\n',
  );
}

function runLine(run: RunInfo): string {
  const waiting = run.pending > 0 ? `, ${run.pending} waiting` : '';
  return `  ${run.id}  ${run.status.padEnd(9)} ${age(run.startedAt).padStart(4)}  ${run.attached} attached${waiting}  ${run.label}`;
}

async function list(args: string[]): Promise<void> {
  const { flags } = parseArgs(args);
  const client = await connected();
  const runs = await client.request('run.list', flags.has('all') ? {} : { active: true });
  client.close();
  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify(runs)}\n`);
    return;
  }
  if (runs.length === 0) {
    process.stdout.write(flags.has('all') ? 'No runs.\n' : 'No active runs. Use --all to include finished ones.\n');
    return;
  }
  process.stdout.write(`${runs.map(runLine).join('\n')}\n`);
}

function runIdArg(args: string[], command: string): { runId: string; flags: Map<string, string | true> } {
  const { flags, positional } = parseArgs(args);
  const runId = positional[0];
  if (!runId) fail(`opsh: usage: opsh daemon ${command} <run-id>. Find ids with "opsh daemon list".`);
  return { runId, flags };
}

async function follow(args: string[]): Promise<void> {
  const { runId, flags } = runIdArg(args, 'follow');
  const client = await connected();
  const onSigint = (): void => {
    process.stderr.write(`\nopsh: detached; the run continues. Reattach with "opsh daemon follow ${runId}".\n`);
    client.close();
    process.exit(130);
  };
  process.once('SIGINT', onSigint);
  const json = flags.has('json');
  let redactor = new Redactor();
  try {
    const loaded = await loadConfig();
    redactor = new Redactor(loaded.config.app.redactionPatterns);
  } catch {
    // Redaction defaults are still applied if configuration cannot be loaded.
  }
  let currentRun: RunInfo | undefined;
  try {
    const runs = await client.request('run.list', {});
    const runInfo = runs.find((entry) => entry.id === runId);
    if (!runInfo) fail(`opsh: run ${runId} was not found.`);
    currentRun = runInfo;
    if (json) {
      process.stdout.write(serializeHeadlessRecord(headlessStartedRecord(runInfo), redactor));
    }
    const result = await followRun(client, runId, {
      json,
      interactive: !flags.has('no-input') && Boolean(process.stdin.isTTY),
      run: runInfo,
      redactor,
    });
    const exitCode = exitCodeFor(result.run.status);
    if (json) {
      process.stdout.write(
        serializeHeadlessRecord(
          headlessResultRecord({
            run: result.run,
            ...(result.task ? { task: result.task } : {}),
            seq: result.lastSeq + 1,
            exitCode,
          }),
          redactor,
        ),
      );
    }
    process.exitCode = exitCode;
    if (result.run.error) process.stderr.write(`opsh: ${result.run.error}\n`);
  } catch (error) {
    const message = redactor.redact((error as Error).message);
    if (json) {
      let runInfo = currentRun;
      if (!runInfo) {
        const runs = await client.request('run.list', {}).catch(() => []);
        runInfo = runs.find((entry) => entry.id === runId);
      }
      if (runInfo) {
        process.stdout.write(
          serializeHeadlessRecord(
            headlessResultRecord({
              run: { ...runInfo, status: 'failed', error: message },
              seq: resultSeqAfter(error),
              exitCode: 1,
            }),
            redactor,
          ),
        );
      }
    }
    process.stderr.write(`opsh: ${message}\n`);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onSigint);
    client.close();
  }
}

async function cancel(args: string[]): Promise<void> {
  const { runId } = runIdArg(args, 'cancel');
  const client = await connected();
  try {
    const run = await client.request('run.cancel', { runId });
    process.stdout.write(`${run.status === 'running' ? 'Cancelling' : 'Already finished:'} ${run.id}\n`);
  } catch (error) {
    fail(`opsh: ${(error as Error).message}`);
  } finally {
    client.close();
  }
}
