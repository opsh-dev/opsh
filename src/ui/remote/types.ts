import type { ConversationContextSnapshot } from '../../schema/session.js';
import type { AgentEvent } from '../../agent/types.js';
import type { HostConfig } from '../../config/types.js';
import type { ConnectionStatus, HostView } from '../../core/types.js';
import type { RunInfo, RunRequest } from '../../protocol/types.js';
import type { TaskServer } from '../../client/discovery.js';

/**
 * How the TUI gets a task server. The CLI provides it, because only the CLI
 * may start the server code inside this process.
 */
export interface TaskServerSource {
  /** The shared daemon when `useShared` and one runs, otherwise a private server. */
  connect(useShared: boolean, warn: (text: string) => void): Promise<TaskServer>;
  startPrivate(): Promise<TaskServer>;
}

/**
 * What the host UI needs from a connection pool. The in-process
 * `ConnectionManager` satisfies it; in daemon mode the daemon's pool does, so
 * the sidebar shows the connections tasks actually use.
 */
export interface HostConnections {
  getHost(name: string): HostConfig | undefined;
  addHost(host: HostConfig): void;
  replaceHost(originalName: string, host: HostConfig): void;
  removeHost(name: string): void;
  status(name: string): ConnectionStatus;
  error(name: string): string | undefined;
  list(): HostView[];
  connect(name: string): Promise<void>;
  disconnect(name: string): Promise<void>;
  reconnect(name: string): Promise<void>;
}

export interface RemoteRunHandlers {
  /** One agent event; `context` is the final conversation, carried on `task-end`. */
  event(event: AgentEvent, context?: ConversationContextSnapshot): void;
  /** The run ended; `context` is set when no `task-end` delivered it, for example after a late attach. */
  end(run: RunInfo, context?: ConversationContextSnapshot): void;
}

/**
 * Runs executed by the daemon on behalf of one TUI tab. Both calls resolve
 * when the run ends, or with `undefined` when the daemon connection is lost
 * (the run keeps going there). Aborting `signal` cancels the run.
 */
export interface RemoteRuns {
  start(request: RunRequest, handlers: RemoteRunHandlers, signal: AbortSignal): Promise<RunInfo | undefined>;
  attach(run: RunInfo, handlers: RemoteRunHandlers, signal: AbortSignal): Promise<RunInfo | undefined>;
}

/**
 * Where this TUI's tasks run. `private` is the normal case, a server inside
 * this process. `lost` means the daemon went away and new tasks run in a
 * private server; `offline` means no server can run tasks.
 */
export type ServerStatus = 'private' | 'daemon' | 'reconnecting' | 'lost' | 'offline';
