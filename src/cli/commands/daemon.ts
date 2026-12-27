import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import type { DaemonClient } from '../../client/client.js';
import { DaemonUnavailableError, ensureDaemon, findDaemon, liveRegistration, versionSkew } from '../../client/discovery.js';
import {
  activeRuns,
  inspectDaemon,
  requestStop,
  requestStopWhenIdle,
  waitForExit,
  type StopAnswer,
} from '../../client/lifecycle.js';
import { clearRegistration, daemonLogPath, ensurePrivateDir } from '../../protocol/registration.js';
import {
  headlessResultRecord,
  headlessStartedRecord,
  serializeHeadlessRecord,
} from '../../protocol/headless.js';
import type { DaemonRegistration, RunInfo } from '../../protocol/types.js';
import { loadConfig } from '../../config/loader.js';
import { Redactor } from '../../safety/redaction.js';
import { isProcessAlive } from '../../util/process.js';
import { fail } from '../../startup.js';
import { parseArgs } from '../args.js';
import { exitCodeFor, followRun, resultSeqAfter } from '../daemonRun.js';

const USAGE = `Usage:
  opsh daemon start            start the background daemon
  opsh daemon stop [--force]   stop it; --force cancels active runs
  opsh daemon restart [--wait|--force]
                               stop it and start this opsh version; --wait lets
                               active runs finish first, --force cancels them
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
    case 'restart':
      return restart(rest);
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
  let running: DaemonClient | undefined;
  try {
    running = await findDaemon('cli');
  } catch (error) {
    fail((error as Error).message);
  }
  if (running) {
    const { registration } = running;
    running.close();
    process.stdout.write(`opsh daemon is already running (pid ${registration.pid})\n`);
    const skew = versionSkew(registration);
    if (skew) process.stdout.write(`${skew}\n`);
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

async function stop(args: string[]): Promise<void> {
  const { flags } = parseArgs(args);
  const registration = await liveRegistration();
  if (!registration) {
    process.stdout.write('opsh daemon is not running\n');
    return;
  }
  await stopDaemon(registration, flags.has('force') ? 'force' : 'refuse');
  process.stdout.write(`opsh daemon stopped (pid ${registration.pid})\n`);
}

/** What to do with active runs: leave the daemon alone, wait for them, or cancel them. */
type ActiveRunPolicy = 'refuse' | 'wait' | 'force';

/**
 * Stop the registered daemon, which may come from another opsh release, and
 * return once its process has exited. Only `force` cancels active runs.
 */
async function stopDaemon(registration: DaemonRegistration, policy: ActiveRunPolicy): Promise<void> {
  const { pid } = registration;
  // The pid may have been reused after a crash: never signal it unverified.
  const info = await inspectDaemon(registration);
  if (!info) {
    if (!isProcessAlive(pid)) return;
    fail(
      `opsh: could not verify the daemon at ${registration.url} (pid ${pid}); stop it manually with "kill ${pid}" if you are sure.`,
    );
  }
  const answer = policy === 'wait' ? await waitUntilIdle(registration) : await requestStop(registration, policy === 'force');
  if (answer === 'busy') {
    const runs = activeRuns(info);
    fail(
      [
        `opsh: the daemon (pid ${pid}) has active runs; nothing was stopped.`,
        ...runs.map(runLine),
        'Use "opsh daemon restart --wait" to restart it once they finish, or --force to cancel them.',
      ].join('\n'),
    );
  }
  if (answer === 'unanswered' && isProcessAlive(pid)) {
    if (policy !== 'force') {
      fail(`opsh: the daemon (pid ${pid}, opsh ${registration.version}) did not accept the stop request. --force ends it and cancels its active runs.`);
    }
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      fail(`opsh: could not signal daemon pid ${pid}: ${(error as Error).message}`);
    }
  }
  if (!(await waitForExit(pid))) fail(`opsh: the daemon (pid ${pid}) did not stop in time. See ${daemonLogPath()}.`);
  await clearRegistration(pid).catch(() => {});
}

async function waitUntilIdle(registration: DaemonRegistration): Promise<StopAnswer> {
  const onSigint = (): void => {
    process.stderr.write(`\nopsh: stopped waiting; the daemon (pid ${registration.pid}) keeps running.\n`);
    process.exit(130);
  };
  process.once('SIGINT', onSigint);
  try {
    return await requestStopWhenIdle(registration, {
      onWaiting: (runs) =>
        process.stdout.write(
          `Waiting for active runs to finish; Ctrl+C stops waiting and leaves the daemon running.\n${runs.map(runLine).join('\n')}\n`,
        ),
    });
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
}

async function restart(args: string[]): Promise<void> {
  const { flags } = parseArgs(args);
  if (flags.has('wait') && flags.has('force')) fail('opsh: use either --wait or --force, not both.');
  const registration = await liveRegistration();
  if (registration) {
    await stopDaemon(registration, flags.has('force') ? 'force' : flags.has('wait') ? 'wait' : 'refuse');
    process.stdout.write(`opsh daemon stopped (pid ${registration.pid}, opsh ${registration.version})\n`);
  }
  await start();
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
  const skew = versionSkew(client.registration);
  if (json) {
    process.stdout.write(`${JSON.stringify({ running: true, ...info })}\n`);
    return;
  }
  process.stdout.write(
    [
      `opsh daemon running: pid ${info.pid}, opsh ${info.version}, up ${age(info.startedAt)}`,
      ...(skew ? [skew] : []),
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
