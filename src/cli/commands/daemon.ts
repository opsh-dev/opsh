import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import type { DaemonClient } from '../../client/client.js';
import { DaemonUnavailableError, ensureDaemon, findDaemon, liveRegistration } from '../../client/discovery.js';
import { daemonLogPath, ensurePrivateDir } from '../../protocol/registration.js';
import type { RunInfo } from '../../protocol/types.js';
import { fail } from '../../startup.js';
import { splitArgs } from '../args.js';
import { exitCodeFor, followRun } from '../daemonRun.js';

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

async function stop(args: string[]): Promise<void> {
  const { flags } = splitArgs(args);
  const registration = await liveRegistration();
  if (!registration) {
    process.stdout.write('opsh daemon is not running\n');
    return;
  }
  const client = await connected();
  try {
    await client.request('daemon.stop', { force: flags.has('force') });
  } catch (error) {
    client.close();
    fail(`opsh: ${(error as Error).message}`);
  }
  client.close();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && (await liveRegistration())?.pid === registration.pid) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  process.stdout.write(`opsh daemon stopped (pid ${registration.pid})\n`);
}

function age(since: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000));
  if (seconds < 120) return `${seconds}s`;
  if (seconds < 7_200) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3_600)}h`;
}

async function status(args: string[]): Promise<void> {
  const { flags } = splitArgs(args);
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
  const { flags } = splitArgs(args);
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
  const { flags, positional } = splitArgs(args);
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
  try {
    const { run } = await followRun(client, runId, {
      json: flags.has('json'),
      interactive: !flags.has('no-input') && Boolean(process.stdin.isTTY),
    });
    process.exitCode = exitCodeFor(run.status);
    if (run.error) process.stderr.write(`opsh: ${run.error}\n`);
  } catch (error) {
    process.stderr.write(`opsh: ${(error as Error).message}\n`);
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

