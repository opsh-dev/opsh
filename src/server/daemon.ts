import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { createServices } from '../agent/services.js';
import { SessionStore } from '../agent/session.js';
import { loadConfig } from '../config/loader.js';
import { OPSH_VERSION } from '../config/defaults.js';
import { resolveTarget } from '../core/target.js';
import type { DaemonConfig } from '../config/types.js';
import {
  acquireDaemonLock,
  clearRegistration,
  daemonLogPath,
  ensurePrivateDir,
  readRegistration,
  writeRegistration,
} from '../protocol/registration.js';
import { probeDaemon } from '../protocol/health.js';
import { parseParams } from '../protocol/schema.js';
import {
  API_VERSION,
  PROTOCOL_VERSION,
  type DaemonInfo,
  type DaemonRegistration,
  type HostSummary,
  type Method,
  type Params,
  type Result,
} from '../protocol/types.js';
import { Redactor } from '../safety/redaction.js';
import { UserError } from '../util/errors.js';
import { daemonDir } from '../util/paths.js';
import { isProcessAlive } from '../util/process.js';
import { ClientRegistry, type ConnectedClient } from './clients.js';
import { WorkspaceContexts, hostStatuses, type ServicesFactory, type WorkspaceContext } from './contexts.js';
import { RequestError } from './requestError.js';
import { createHttpServer } from './http.js';
import { InteractionBroker, type Audience } from './interactions.js';
import { RunError, RunManager, promptScope, type ProviderFactory } from './runs.js';
import { SessionWriter } from './sessionWriter.js';
import type { ClientHandle, SseSink } from './types.js';

/** Rotate the log at startup once it grows past this. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** How long shutdown waits for cancelled runs to settle. */
const STOP_GRACE_MS = 10_000;
/** A client with no stream and no activity this long is treated as gone. */
const CLIENT_TTL_MS = 5 * 60_000;

export interface DaemonOptions {
  /**
   * `shared` (default): the user's background daemon, found through its
   * registration file. `private`: a server for one TUI or `opsh exec` process,
   * started inside it on an ephemeral loopback port with no registration, no
   * idle stop, and no log file. It stops with its owner, and its credentials
   * with it.
   */
  scope?: 'shared' | 'private';
  /** Fixed loopback port; defaults to an ephemeral one. */
  port?: number;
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
 * approvals for this user, and serves clients over a loopback HTTP API.
 *
 * The transport uses a managed local service model: a 0600 registration file
 * advertises a loopback URL, a per-start password, and the daemon's identity;
 * clients probe `/api/info`, send requests as ordinary HTTP calls, and follow
 * runs and host status over server-sent events. The engine, executor, policy,
 * and audit path are unchanged; the daemon only changes who waits on them.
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

  const releaseLock = shared ? await acquireDaemonLock() : undefined;
  let server: ReturnType<typeof createHttpServer> | undefined;
  try {
    if (shared) {
      const existing = await readRegistration();
      if (existing && isProcessAlive(existing.pid) && (await probeDaemon(existing))) {
        throw new UserError(`opsh: a daemon is already running (pid ${existing.pid}, ${existing.url})`);
      }
      // A crashed or unresponsive daemon leaves a registration nobody can use.
      if (existing) await clearRegistration(existing.pid).catch(() => {});
    }

    const password = randomBytes(32).toString('base64url');
    const clients = new ClientRegistry({
      onNew: (client) => {
        log(`client connected: ${client.label}`);
        checkIdle();
        broker.refresh();
      },
      onGone: (client) => {
        for (const context of contexts.all()) context.watchers.delete(client.id);
        runs.clientGone(client);
        log(`client disconnected: ${client.label}`);
        checkIdle();
      },
    });
    const broker = new InteractionBroker({ timeoutMs: () => settings.approvalTimeoutMinutes * 60_000 });
    const sessions = new SessionWriter(log);
    let runs!: RunManager;
    let url = '';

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
        throw new Error(
          `opsh: ${title} for ${host} needs an interactive client; run it from the TUI or attach with "opsh daemon follow".`,
        );
      }
      const client = scope?.client && !scope.client.closed ? scope.client : undefined;
      const audience: Audience = run
        ? run.audience
        : client
          ? { recipients: () => (client.closed ? [] : [client]) }
          : contextAudience(key);
      const ask = () =>
        broker.request(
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
      const outcome = await (run ? run.waitForOperator(ask) : ask());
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
            password: (host, label, signal) =>
              askSecret(key, 'SSH authentication', `${label} for ${host}:`, host, signal),
            passphrase: (host, keyPath, signal) =>
              askSecret(key, 'SSH key passphrase', `Passphrase for ${keyPath} (${host}):`, host, signal),
            challenge: (host, question, signal) =>
              askSecret(key, 'SSH authentication', `${host} asks:\n${question}`, host, signal),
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
      clients.prune(CLIENT_TTL_MS);
      if (clients.size > 0 || runs.activeCount() > 0) return;
      idleTimer = setTimeout(() => void stop('idle'), settings.idleTimeoutMinutes * 60_000);
      idleTimer.unref?.();
    };

    runs = new RunManager({
      contexts,
      broker,
      sessions,
      ...(options.providerFactory ? { providerFactory: options.providerFactory } : {}),
      retainMs: () => settings.retainRunsMinutes * 60_000,
      log,
      onChange: (run) => {
        checkIdle();
        for (const client of clients.all()) client.send({ type: 'run-status', run });
      },
    });
    // HTTP requests leave no close event, so expire silent clients on a timer.
    const housekeeping = setInterval(() => {
      clients.prune(CLIENT_TTL_MS);
      checkIdle();
    }, 60_000);
    housekeeping.unref?.();

    const startedAt = new Date().toISOString();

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

    const handlers: { [M in Method]: (client: ClientHandle, params: Params<M>) => Promise<Result<M>> } = {
      'daemon.info': async (client) => info(client),
      'daemon.stop': async (_client, params) => {
        if (!params.force && runs.activeCount() > 0) {
          throw new RequestError(
            'busy',
            `${runs.activeCount()} run(s) are active; stop with --force to cancel them`,
          );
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
      'hosts.list': async (_client, params): Promise<HostSummary[]> => {
        const context = await contexts.get(params.cwd);
        const statuses = new Map(
          hostStatuses(context.services).map((status) => [status.name, status]),
        );
        return context.services.hostConfigs.map((host) => {
          const status = statuses.get(host.name);
          return {
            name: host.name,
            address: host.address,
            port: host.port,
            user: host.user,
            tags: [...host.tags],
            ...(host.group ? { group: host.group } : {}),
            ...(host.platform ? { platform: host.platform } : {}),
            ...(host.shell ? { shell: host.shell } : {}),
            status: status?.status ?? 'disconnected',
            attempt: status?.attempt ?? 0,
            ...(status?.error ? { error: status.error } : {}),
            ...(status?.lastConnectedAt ? { lastConnectedAt: status.lastConnectedAt } : {}),
          };
        });
      },
      'target.resolve': async (_client, params) => {
        const context = await contexts.get(params.cwd);
        const resolved = resolveTarget(params.expression, context.services.hostConfigs);
        return {
          expression: resolved.expression,
          hosts: resolved.hosts.map((host) => host.name),
          missingTerms: resolved.missingTerms,
        };
      },
      'sessions.list': async () => new SessionStore().list(),
      'sessions.get': async (_client, params) => {
        const session = await new SessionStore().load(params.sessionId);
        if (!session) throw new RequestError('not-found', `session ${params.sessionId} was not found`);
        return session;
      },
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
      'mcp.status': async (_client, params) => {
        const context = await contexts.get(params.cwd);
        if (params.reconnect) await context.services.mcp.reset();
        const statuses = await context.services.mcp.connectAll();
        return {
          servers: statuses.map((status) => ({
            name: status.name,
            source: status.source,
            transport: status.transport,
            enabled: status.enabled,
            state: status.state,
            toolCount: status.toolCount,
            tools: status.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              readOnly: tool.readOnly,
            })),
            ...(status.description ? { description: status.description } : {}),
            ...(status.error ? { error: status.error } : {}),
          })),
          problems: context.services.mcpConfig.problems.map((problem) => ({
            name: problem.name,
            source: problem.source,
            error: problem.error,
          })),
          warnings: [...context.services.mcpConfig.warnings],
        };
      },
    };

    const info = (client: ClientHandle): DaemonInfo => ({
      version: OPSH_VERSION,
      apiVersion: API_VERSION,
      protocol: PROTOCOL_VERSION,
      pid: process.pid,
      startedAt,
      url,
      clients: Math.max(0, clients.size - (clients.get(client.id) ? 1 : 0)),
      runs: runs.list({ active: true }),
    });

    const toRequestError = (error: unknown): Error => {
      if (error instanceof RequestError || error instanceof RunError) {
        return new RequestError(error.code, redactor.redact(error.message));
      }
      const message = redactor.redact(error instanceof Error ? error.message : String(error));
      if (error instanceof UserError || (error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return new RequestError('bad-request', message);
      }
      log(`request failed: ${message}`);
      return new RequestError('internal', message);
    };

    /** The global feed: run status, host status, notices, and run-less interactions. */
    const openGlobalStream = (client: ConnectedClient, sink: SseSink): (() => void) => {
      const detach = client.attachSink(undefined, sink);
      sink.write('server.connected', { clientId: client.id });
      for (const run of runs.list({ active: true })) sink.write('run-status', run);
      for (const context of contexts.all()) {
        const watcher = context.watchers.get(client.id);
        if (watcher) {
          sink.write('hosts', { cwd: watcher.cwd, hosts: hostStatuses(context.services) });
        }
      }
      return detach;
    };

    server = createHttpServer({
      password,
      clients,
      dispatch: async (client, method, params) => {
        let validated: unknown;
        try {
          validated = parseParams(method, params);
        } catch (error) {
          throw new RequestError('bad-request', (error as Error).message);
        }
        try {
          return await (handlers[method] as (client: ClientHandle, params: unknown) => Promise<unknown>)(
            client,
            validated,
          );
        } catch (error) {
          throw toRequestError(error);
        }
      },
      openGlobalStream,
      openRunStream: (client, runId, fromSeq, sink) => runs.openStream(client, runId, fromSeq, sink),
      hasRun: (runId) => runs.get(runId) !== undefined,
      log,
    });

    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(options.port ?? 0, '127.0.0.1', () => {
        server!.off('error', reject);
        const address = server!.address() as AddressInfo;
        url = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
    server.on('error', (error) => log(`server error: ${error.message}`));

    const registration: DaemonRegistration = {
      protocol: PROTOCOL_VERSION,
      version: OPSH_VERSION,
      pid: process.pid,
      url,
      password,
      startedAt,
    };
    if (shared) await writeRegistration(registration);
    log(`daemon started: pid ${process.pid}, opsh ${OPSH_VERSION}, ${url}`);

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
        clearInterval(housekeeping);
        server!.close();
        for (const client of clients.all()) {
          client.send({ type: 'notice', text: `opsh daemon is stopping (${reason}).`, tone: 'warn' });
        }
        await runs.cancelAll(STOP_GRACE_MS);
        await sessions.flushAll();
        broker.abortAll();
        runs.close();
        await contexts.shutdownAll();
        clients.closeAll();
        server!.closeAllConnections();
        if (shared) {
          await clearRegistration(process.pid);
          await releaseLock?.();
        }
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
  } catch (error) {
    await releaseLock?.().catch(() => {});
    server?.close();
    throw error;
  }
}

async function rotateLog(): Promise<void> {
  const file = daemonLogPath();
  try {
    if ((await fs.stat(file)).size > MAX_LOG_BYTES) await fs.rename(file, `${file}.1`);
  } catch {
    // No log yet.
  }
}
