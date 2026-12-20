import type { ConversationContextSnapshot, SessionFile, SessionSummary } from '../schema/session.js';
import type {
  ClientKind,
  DaemonInfo,
  DaemonRegistration,
  DirectRunRequest,
  EventEnvelope,
  HostSummary,
  Interaction,
  InteractionReply,
  McpStatusResult,
  PromptRunRequest,
  RunInfo,
  RunRequest,
  RunbookRunRequest,
  TargetResolutionResult,
} from '../protocol/types.js';
import { API_VERSION } from '../protocol/types.js';
import { readRegistration } from '../protocol/registration.js';
import { DaemonClient, DaemonRequestError, DaemonTransportError, clientIdentity } from './client.js';
import { RunStream } from './runStream.js';

export { API_VERSION };
export { DaemonRequestError, DaemonTransportError };
export type {
  DaemonInfo,
  DaemonRegistration,
  EventEnvelope,
  HostSummary,
  Interaction,
  InteractionReply,
  McpStatusResult,
  RunInfo,
  RunRequest,
  TargetResolutionResult,
};
export type { SessionFile, SessionSummary };

type WithOptionalTargetHosts<T> = T extends unknown
  ? Omit<T, 'targetHosts'> & { targetHosts?: string[] }
  : never;

/**
 * Public run input. `targetHosts` may be omitted: the client resolves
 * `targetExpression` through the daemon before starting the run.
 */
export type RunRequestInput = WithOptionalTargetHosts<
  PromptRunRequest | DirectRunRequest | RunbookRunRequest
>;

export interface OpshClientConnectOptions {
  /** Use an explicit daemon registration instead of discovery. */
  registration?: DaemonRegistration;
  /** Client kind sent to the daemon; defaults to `cli`. */
  kind?: ClientKind;
  timeoutMs?: number;
}

export interface RunHandlers {
  event(envelope: EventEnvelope): void;
  interaction?(interaction: Interaction): void;
  resolved?(interactionId: string, by?: string): void;
  end(run: RunInfo, context?: ConversationContextSnapshot): void;
}

export interface FollowRunOptions {
  /** Skip events with a sequence number at or below this value. */
  fromSeq?: number;
}

/** Handle for one attached run stream. */
export class RunSubscription {
  constructor(
    private readonly client: OpshClient,
    private readonly stream: RunStream,
    readonly runId: string,
  ) {}

  get sequence(): number {
    return this.stream.sequence;
  }

  /** Stop receiving events and tell the daemon this client detached. */
  detach(): Promise<void> {
    return this.stream.detach();
  }

  /** Stop receiving locally without telling the daemon. */
  dispose(): void {
    this.stream.dispose();
  }

  /** Answer a pending approval, question, or secret prompt for this run. */
  reply(interactionId: string, reply: InteractionReply): Promise<boolean> {
    return this.client.reply(interactionId, reply);
  }

  cancel(): Promise<RunInfo> {
    return this.client.cancelRun(this.runId);
  }
}

/**
 * Typed client for the opsh local task server. It discovers the running
 * daemon, authenticates with the registration password, checks the public API
 * version, and wraps typed requests plus ordered run streams.
 */
export class OpshClient {
  private constructor(
    private readonly client: DaemonClient,
    readonly registration: DaemonRegistration,
    private infoCache: DaemonInfo,
  ) {}

  /** Connect to a running daemon, or an explicit registration. */
  static async connect(options: OpshClientConnectOptions = {}): Promise<OpshClient> {
    const registration = options.registration ?? (await readRegistration());
    if (!registration) {
      throw new DaemonRequestError(
        'not-found',
        'opsh: no daemon is running. Start one with "opsh daemon start".',
      );
    }
    const client = await DaemonClient.connect(
      registration,
      clientIdentity(options.kind ?? 'cli'),
      options.timeoutMs,
    );
    try {
      const info = await client.request('daemon.info', {});
      if (info.apiVersion !== API_VERSION) {
        throw new DaemonRequestError(
          'protocol-mismatch',
          `opsh: the running daemon speaks public API v${String(info.apiVersion ?? 'unknown')}; this client speaks v${API_VERSION}. Upgrade opsh and restart the daemon.`,
        );
      }
      return new OpshClient(client, registration, info);
    } catch (error) {
      client.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.client.closed;
  }

  /** Last daemon info received at connect time. */
  get infoCacheSnapshot(): DaemonInfo {
    return this.infoCache;
  }

  async info(): Promise<DaemonInfo> {
    const info = await this.client.request('daemon.info', {});
    this.infoCache = info;
    return info;
  }

  listHosts(cwd: string): Promise<HostSummary[]> {
    return this.client.request('hosts.list', { cwd });
  }

  resolveTarget(cwd: string, expression: string): Promise<TargetResolutionResult> {
    return this.client.request('target.resolve', { cwd, expression });
  }

  listSessions(): Promise<SessionSummary[]> {
    return this.client.request('sessions.list', {});
  }

  getSession(sessionId: string): Promise<SessionFile> {
    return this.client.request('sessions.get', { sessionId });
  }

  listRuns(filter: { sessionId?: string; active?: boolean } = {}): Promise<RunInfo[]> {
    return this.client.request('run.list', filter);
  }

  /** Configured MCP servers, their tools, and connection state for one directory. */
  mcpStatus(cwd: string, options: { reconnect?: boolean } = {}): Promise<McpStatusResult> {
    return this.client.request('mcp.status', { cwd, ...options });
  }

  cancelRun(runId: string): Promise<RunInfo> {
    return this.client.request('run.cancel', { runId });
  }

  async reply(interactionId: string, reply: InteractionReply): Promise<boolean> {
    const result = await this.client.request('interaction.reply', { interactionId, reply });
    return result.accepted;
  }

  /**
   * Start a run. When `targetHosts` is omitted, `targetExpression` is resolved
   * through the daemon first.
   */
  async startRun(input: RunRequestInput): Promise<RunInfo> {
    let targetHosts = input.targetHosts;
    if (targetHosts === undefined) {
      targetHosts = input.targetExpression.trim()
        ? (await this.resolveTarget(input.cwd, input.targetExpression)).hosts
        : [];
    }
    const request = { ...input, targetHosts } as RunRequest;
    return this.client.request('run.start', request);
  }

  /** Attach to a run and replay its buffered events, then stream live updates. */
  async followRun(
    runId: string,
    handlers: RunHandlers,
    options: FollowRunOptions = {},
  ): Promise<RunSubscription> {
    const stream = new RunStream(
      this.client,
      runId,
      {
        event: (envelope) => handlers.event(envelope),
        interaction: (interaction) => handlers.interaction?.(interaction),
        resolved: (interactionId, by) => handlers.resolved?.(interactionId, by),
        end: (run, context) => handlers.end(run, context),
      },
      options,
    );
    await stream.attach();
    return new RunSubscription(this, stream, runId);
  }

  close(): void {
    this.client.close();
  }
}

/** Connect to the running daemon using the public API v1 client. */
export function connect(options: OpshClientConnectOptions = {}): Promise<OpshClient> {
  return OpshClient.connect(options);
}
