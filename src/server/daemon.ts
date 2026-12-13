import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { createServices } from '../agent/services.js';
import { loadConfig } from '../config/loader.js';
import { OPSH_VERSION } from '../config/defaults.js';
import type { DaemonConfig } from '../config/types.js';
import {
  clearRegistration,
  daemonLogPath,
  defaultEndpoint,
  ensurePrivateDir,
  isNamedPipe,
  isProcessAlive,
  privateEndpoint,
  probeEndpoint,
  removeOrphanPrivateSockets,
  readRegistration,
  writeRegistration,
} from '../protocol/endpoint.js';
import {
  PROTOCOL_VERSION,
  type DaemonInfo,
  type DaemonRegistration,
  type Method,
  type Params,
  type Result,
  type WireError,
} from '../protocol/types.js';
import { Redactor } from '../safety/redaction.js';
import { UserError } from '../util/errors.js';
import { daemonDir } from '../util/paths.js';
import { ClientConnection, RequestError } from './connection.js';
import { WorkspaceContexts, hostStatuses, type ServicesFactory, type WorkspaceContext } from './contexts.js';
import { InteractionBroker, type Audience } from './interactions.js';
import { RunError, RunManager, promptScope, type ProviderFactory } from './runs.js';
import { SessionWriter } from './sessionWriter.js';
import type { ClientHandle } from './types.js';

/** Rotate the log at startup once it grows past this. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** How long shutdown waits for cancelled runs to settle. */
const STOP_GRACE_MS = 10_000;

export interface DaemonOptions {
  /**
   * `shared` (default): the user's background daemon, found through its
   * registration file. `private`: a server for one TUI or `opsh exec` process,
   * started inside it on a fresh endpoint with no registration, no idle stop,
   * and no log file. It stops with its owner, and its credentials with it.
   */
  scope?: 'shared' | 'private';
  /** Unix socket path or named pipe; defaults to the per-data-directory endpoint. */
  endpoint?: string;
  /** Mirror log lines to stderr, for `opsh daemon serve` in the foreground. */
  logToStderr?: boolean;
  installSignalHandlers?: boolean;
  /** Test seams. */
  createServices?: ServicesFactory;
  providerFactory?: ProviderFactory;
  settings?: Partial<DaemonConfig>;
}

export interface RunningDaemon {
  registration: DaemonRegistration;
  /** Resolves once the daemon has fully stopped. */
  closed: Promise<void>;
  stop(reason?: string): Promise<void>;
}

/**
 * Start the opsh daemon: one process that owns SSH connections, runs, and
 * approvals for this user, and serves clients over a private local endpoint.
 * The engine, executor, policy, and audit path are the same as in-process
 * runs; the daemon only changes who waits on them.
 */
export async function startDaemon(options: DaemonOptions = {}): Promise<RunningDaemon> {
  const dir = daemonDir();
  await ensurePrivateDir(dir);
  const loaded = await loadConfig({ cwd: dir });
  const shared = (options.scope ?? 'shared') === 'shared';
  const settings: DaemonConfig = {
    ...loaded.config.daemon,
    // A private server lives exactly as long as its owner.
    ...(shared ? {} : { idleTimeoutMinutes: 0 }),
    ...options.settings,
  };
  const redactor = new Redactor(loaded.config.app.redactionPatterns);

  if (shared) await rotateLog();
  const log = (line: string): void => {
    const text = `${new Date().toISOString()} ${redactor.redact(line)}\n`;
    if (options.logToStderr) process.stderr.write(text);
    if (shared) void fs.appendFile(daemonLogPath(), text, { mode: 0o600 }).catch(() => {});
  };

  if (shared) {
    const existing = await readRegistration();
    if (existing && isProcessAlive(existing.pid) && (await probeEndpoint(existing.endpoint))) {
      throw new UserError(`opsh: a daemon is already running (pid ${existing.pid}, ${existing.endpoint})`);
    }
  }

  const endpoint = options.endpoint ?? (shared ? defaultEndpoint() : privateEndpoint());
  if (!isNamedPipe(endpoint)) {
    await ensurePrivateDir(path.dirname(endpoint));
    if (!shared) await removeOrphanPrivateSockets(path.dirname(endpoint));
    await removeStaleSocket(endpoint);
  }

  const clients = new Map<string, ClientConnection>();
  const broker = new InteractionBroker({ timeoutMs: () => settings.approvalTimeoutMinutes * 60_000 });
  let runs!: RunManager;

  /** Clients that may answer a prompt no run or client owns: everyone using that directory. */
  const contextAudience = (key: string): Audience => ({
    recipients: () => {
      const found = new Map<string, ClientHandle>();
      const context = contexts.peek(key);
      for (const { client } of context?.watchers.values() ?? []) found.set(client.id, client);
      for (const run of runs.activeIn(key)) {
        for (const client of run.audience.recipients()) found.set(client.id, client);
      }
      return [...found.values()].filter((client) => !client.closed);
    },
  });

  const askSecret = async (
    key: string,
    title: string,
    label: string,
    host: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    const scope = promptScope.getStore();
    const run = scope?.run && !scope.run.finished ? scope.run : undefined;
    if (run?.headless) {
      throw new Error(`opsh: ${title} for ${host} needs an interactive client; run it from the TUI or attach with "opsh daemon follow".`);
    }
    const client = scope?.client && !scope.client.closed ? scope.client : undefined;
    const audience: Audience = run
      ? run.audience
      : client
        ? { recipients: () => (client.closed ? [] : [client]) }
        : contextAudience(key);
    const outcome = await broker.request(
      {
        kind: 'secret',
        title,
        label,
        host,
        ...(run ? { runId: run.info.id } : {}),
        ...(run?.info.sessionId ? { sessionId: run.info.sessionId } : {}),
      },
      audience,
      signal,
    );
    if (outcome.kind === 'reply' && outcome.reply.kind === 'secret') return outcome.reply.secret;
    throw new Error(
      outcome.kind === 'timeout'
        ? `opsh: no client answered the ${title} prompt for ${host} within ${settings.approvalTimeoutMinutes} minute(s)`
        : `opsh: ${title} for ${host} was cancelled`,
    );
  };

  const pendingHostPushes = new Set<WorkspaceContext>();
  const pushHosts = (context: WorkspaceContext): void => {
    // Coalesce bursts of status events into one push per tick.
    if (pendingHostPushes.has(context)) return;
    pendingHostPushes.add(context);
    setImmediate(() => {
      pendingHostPushes.delete(context);
      const hosts = hostStatuses(context.services);
      for (const { client, cwd } of context.watchers.values()) client.send({ type: 'hosts', cwd, hosts });
    });
  };

  const contexts = new WorkspaceContexts(
    {
      prompts: (key) => ({
        prompts: {
          password: (host, label, signal) => askSecret(key, 'SSH authentication', `${label} for ${host}:`, host, signal),
          passphrase: (host, keyPath, signal) =>
            askSecret(key, 'SSH key passphrase', `Passphrase for ${keyPath} (${host}):`, host, signal),
        },
        promptSecret: (title, label, host, signal) => askSecret(key, title, label, host, signal),
      }),
      log,
      onHosts: pushHosts,
    },
    options.createServices ?? createServices,
  );

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stopping: Promise<void> | undefined;
  const checkIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
    if (stopping || settings.idleTimeoutMinutes <= 0) return;
    if (clients.size > 0 || runs.activeCount() > 0) return;
    idleTimer = setTimeout(() => void stop('idle'), settings.idleTimeoutMinutes * 60_000);
    idleTimer.unref?.();
  };

  runs = new RunManager({
    contexts,
    broker,
    sessions: new SessionWriter(log),
    ...(options.providerFactory ? { providerFactory: options.providerFactory } : {}),
    retainMs: () => settings.retainRunsMinutes * 60_000,
    log,
    onChange: (run) => {
      checkIdle();
      for (const client of clients.values()) client.send({ type: 'run-status', run });
    },
  });

  const startedAt = new Date().toISOString();
  const registration: DaemonRegistration = {
    protocol: PROTOCOL_VERSION,
    version: OPSH_VERSION,
    pid: process.pid,
    endpoint,
    token: randomBytes(32).toString('hex'),
    startedAt,
  };

  const hostAction = async (
    client: ClientHandle,
    params: { cwd: string; host: string },
    action: 'connect' | 'disconnect' | 'reconnect',
  ): Promise<Result<'hosts.connect'>> => {
    const context = await contexts.get(params.cwd);
    const { manager } = context.services;
    if (!manager.getHost(params.host)) throw new RequestError('not-found', `unknown host ${params.host}`);
    await promptScope.run({ client }, () => manager[action](params.host));
    const status = hostStatuses(context.services).find((host) => host.name === params.host);
    if (!status) throw new RequestError('not-found', `unknown host ${params.host}`);
    return status;
  };

  const handlers: { [M in Method]: (client: ClientConnection, params: Params<M>) => Promise<Result<M>> } = {
    'daemon.info': async () => info(),
    'daemon.stop': async (_client, params) => {
      if (!params.force && runs.activeCount() > 0) {
        throw new RequestError('busy', `${runs.activeCount()} run(s) are active; stop with --force to cancel them`);
      }
      setImmediate(() => void stop('requested by a client'));
      return { stopping: true };
    },
    'run.start': async (client, params) => runs.start(client, params),
    'run.cancel': async (_client, params) => runs.cancel(params.runId),
    'run.list': async (_client, params) => runs.list(params),
    'run.attach': async (client, params) => runs.attach(client, params.runId, params.fromSeq ?? 0),
    'run.detach': async (client, params) => {
      runs.detach(client, params.runId);
      return {};
    },
    'interaction.reply': async (client, params) => ({
      accepted: broker.reply(client, params.interactionId, params.reply),
    }),
    'hosts.watch': async (client, params) => {
      const context = await contexts.get(params.cwd);
      context.watchers.set(client.id, { client, cwd: params.cwd });
      if (!context.eagerStarted) {
        context.eagerStarted = true;
        // Eager hosts connect once per context, with prompts routed to this client.
        void promptScope
          .run({ client }, () => context.services.manager.connectAllEager())
          .catch((error: unknown) => log(`eager connect in ${context.key}: ${(error as Error).message}`));
      }
      return hostStatuses(context.services);
    },
    'hosts.unwatch': async (client, params) => {
      const key = await contexts.resolveKey(params.cwd).catch(() => undefined);
      if (key) contexts.peek(key)?.watchers.delete(client.id);
      return {};
    },
    'hosts.connect': async (client, params) => hostAction(client, params, 'connect'),
    'hosts.disconnect': async (client, params) => hostAction(client, params, 'disconnect'),
    'hosts.reconnect': async (client, params) => hostAction(client, params, 'reconnect'),
    'context.refresh': async (_client, params) => {
      await contexts.get(params.cwd);
      return {};
    },
  };

  const info = (): DaemonInfo => ({
    version: OPSH_VERSION,
    protocol: PROTOCOL_VERSION,
    pid: process.pid,
    startedAt,
    endpoint,
    clients: clients.size,
    runs: runs.list({ active: true }),
  });

  const toWireError = (error: unknown): WireError => {
    if (error instanceof RequestError || error instanceof RunError) {
      return { code: error.code, message: redactor.redact(error.message) };
    }
    const message = redactor.redact(error instanceof Error ? error.message : String(error));
    if (error instanceof UserError || (error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { code: 'bad-request', message };
    }
    log(`request failed: ${message}`);
    return { code: 'internal', message };
  };

  const server = net.createServer((socket) => {
    // The connection registers itself through its socket handlers.
    new ClientConnection(socket, {
      token: registration.token,
      version: OPSH_VERSION,
      pid: process.pid,
      dispatch: (connection, method, params) =>
        (handlers[method] as (client: ClientConnection, params: unknown) => Promise<unknown>)(connection, params),
      toWireError,
      onAuthenticated: (connection) => {
        clients.set(connection.id, connection);
        log(`client connected: ${connection.label}`);
        checkIdle();
        broker.refresh();
      },
      onClose: (connection) => {
        clients.delete(connection.id);
        for (const context of contexts.all()) context.watchers.delete(connection.id);
        runs.clientGone(connection);
        log(`client disconnected: ${connection.label}`);
        checkIdle();
      },
      log,
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => {
      server.off('error', reject);
      resolve();
    });
  });
  if (!isNamedPipe(endpoint)) await fs.chmod(endpoint, 0o600);
  server.on('error', (error) => log(`server error: ${error.message}`));
  if (shared) await writeRegistration(registration);
  log(`daemon started: pid ${process.pid}, opsh ${OPSH_VERSION}, ${endpoint}`);

  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const onSignal = (signal: NodeJS.Signals): void => void stop(signal);
  if (options.installSignalHandlers) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }

  const stop = (reason = 'stopped'): Promise<void> => {
    stopping ??= (async () => {
      log(`daemon stopping: ${reason}`);
      if (idleTimer) clearTimeout(idleTimer);
      server.close();
      for (const client of clients.values()) {
        client.send({ type: 'notice', text: `opsh daemon is stopping (${reason}).`, tone: 'warn' });
      }
      await runs.cancelAll(STOP_GRACE_MS);
      broker.abortAll();
      runs.close();
      await contexts.shutdownAll();
      for (const client of clients.values()) client.close();
      if (!isNamedPipe(endpoint)) await fs.rm(endpoint, { force: true }).catch(() => {});
      if (shared) await clearRegistration(process.pid);
      if (options.installSignalHandlers) {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
      }
      log('daemon stopped');
      resolveClosed();
    })();
    return stopping;
  };

  checkIdle();
  return { registration, closed, stop };
}

async function removeStaleSocket(endpoint: string): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(endpoint);
  } catch {
    return;
  }
  if (!stat.isSocket()) {
    throw new UserError(`opsh: ${endpoint} exists and is not a socket; refusing to replace it`);
  }
  await fs.rm(endpoint, { force: true });
}

async function rotateLog(): Promise<void> {
  const file = daemonLogPath();
  try {
    if ((await fs.stat(file)).size > MAX_LOG_BYTES) await fs.rename(file, `${file}.1`);
  } catch {
    // No log yet.
  }
}
