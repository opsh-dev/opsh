import process from 'node:process';
import { DaemonClient, clientIdentity } from '../client/client.js';
import { loadConfig } from '../config/loader.js';
import { DaemonUnavailableError, ensureDaemon, findDaemon, versionSkew, type TaskServer } from '../client/discovery.js';
import type { ClientKind } from '../protocol/types.js';
import { startDaemon } from '../server/daemon.js';

export type { TaskServer };

/** Start a private server in this process and connect to it. */
export async function startPrivateServer(kind: ClientKind): Promise<TaskServer> {
  const server = await startDaemon({ scope: 'private' });
  let client: DaemonClient;
  try {
    client = await DaemonClient.connect(server.registration, clientIdentity(kind));
  } catch (error) {
    await server.stop('client could not connect');
    throw error;
  }
  return {
    client,
    shared: false,
    // Stop first so the owner still receives the cancelled runs' last events.
    close: async () => {
      await server.stop('owner exited');
      client.close();
    },
  };
}

function sharedServer(client: DaemonClient): TaskServer {
  return {
    client,
    shared: true,
    close: async () => client.close(),
  };
}

export interface TaskServerChoice {
  /** `auto` uses a running daemon; `never` always starts a private server. */
  use: 'auto' | 'never';
  /** Start the shared daemon when none runs (`--daemon`, `--detach`). */
  start?: boolean;
  /** Report a daemon of another release, or why one could not be used before falling back. */
  warn?: (message: string) => void;
}

/**
 * The shared daemon when it runs and may be used, otherwise a private server.
 * With `start`, the shared daemon is started if needed and failure is an error.
 */
export async function connectTaskServer(kind: ClientKind, choice: TaskServerChoice): Promise<TaskServer> {
  if (choice.start) return sharedServer(await ensureDaemon(kind));
  if (choice.use === 'auto') {
    try {
      const client = await findDaemon(kind);
      if (client) {
        const skew = versionSkew(client.registration);
        if (skew) choice.warn?.(skew);
        return sharedServer(client);
      }
    } catch (error) {
      if (!(error instanceof DaemonUnavailableError)) throw error;
      choice.warn?.(`${error.message} Using a private server for this process.`);
    }
  }
  return startPrivateServer(kind);
}

/** The TUI's way to reach a task server; see `TaskServerSource` in the UI. */
export const tuiServers = {
  connect: (useShared: boolean, warn: (text: string) => void): Promise<TaskServer> =>
    connectTaskServer('tui', { use: useShared ? 'auto' : 'never', warn }),
  startPrivate: (): Promise<TaskServer> => startPrivateServer('tui'),
};

/** Resolve the task server for `opsh exec` and `opsh runbook run` flags. */
export async function connectExecServer(flags: ReadonlyMap<string, string | true>): Promise<TaskServer> {
  const loaded = await loadConfig();
  return connectTaskServer('exec', {
    use: flags.has('no-daemon') ? 'never' : loaded.config.daemon.use,
    start: flags.has('daemon') || flags.has('detach'),
    warn: (message) => process.stderr.write(`${message}\n`),
  });
}
