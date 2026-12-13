import net from 'node:net';
import type { ConversationContextSnapshot } from '../agent/context.js';
import { OPSH_VERSION } from '../config/defaults.js';
import { encodeFrame, FrameDecoder } from '../protocol/framing.js';
import {
  PROTOCOL_VERSION,
  type ClientIdentity,
  type ClientKind,
  type DaemonRegistration,
  type ErrorCode,
  type EventEnvelope,
  type HostStatus,
  type Interaction,
  type Method,
  type Params,
  type Result,
  type RunInfo,
  type ServerMessage,
} from '../protocol/types.js';

/** Events for one run, in order. */
export interface RunListener {
  event(envelope: EventEnvelope): void;
  end(run: RunInfo, context?: ConversationContextSnapshot): void;
  interaction(interaction: Interaction): void;
  resolved(interactionId: string, by?: string): void;
}

/** Messages for a run nobody watches yet are kept briefly, then dropped. */
const ORPHAN_TTL_MS = 60_000;
const MAX_ORPHAN_MESSAGES = 10_000;

export class DaemonRequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DaemonRequestError';
  }
}

export function clientIdentity(kind: ClientKind): ClientIdentity {
  return { kind, pid: process.pid, version: OPSH_VERSION };
}

type RunMessage = Extract<ServerMessage, { type: 'event' | 'run-end' | 'interaction' }>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * One authenticated connection to the daemon. Requests are matched to
 * responses by id; run events, interactions, and host status are pushed.
 */
export class DaemonClient {
  private readonly decoder = new FrameDecoder();
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly runs = new Map<string, RunListener>();
  private readonly orphans = new Map<string, { at: number; messages: RunMessage[] }>();
  private readonly interactionListeners = new Set<(interaction: Interaction) => void>();
  private readonly resolvedListeners = new Set<(interactionId: string, by?: string) => void>();
  private readonly hostListeners = new Set<(cwd: string, hosts: HostStatus[]) => void>();
  private readonly noticeListeners = new Set<(text: string, tone: 'info' | 'warn' | 'error') => void>();
  private readonly closeListeners = new Set<(error?: Error) => void>();
  private readonly runStatusListeners = new Set<(run: RunInfo) => void>();
  private ended = false;
  private closeError?: Error;

  private constructor(
    private readonly socket: net.Socket,
    readonly registration: DaemonRegistration,
    readonly clientId: string,
  ) {
    socket.on('data', (data: Buffer) => this.onData(data));
    socket.on('error', (error) => this.end(error));
    socket.on('close', () => this.end());
  }

  /** Connect, present the token, and wait for the welcome. */
  static connect(
    registration: DaemonRegistration,
    identity: ClientIdentity,
    timeoutMs = 3_000,
  ): Promise<DaemonClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(registration.endpoint);
      const decoder = new FrameDecoder();
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('opsh: timed out connecting to the daemon')), timeoutMs);
      const onData = (data: Buffer): void => {
        let values: unknown[];
        try {
          values = decoder.push(data);
        } catch (error) {
          fail(error as Error);
          return;
        }
        const first = values[0] as ServerMessage | undefined;
        if (!first) return;
        if (first.type === 'fatal') {
          fail(new DaemonRequestError(first.error.code, first.error.message));
          return;
        }
        if (first.type !== 'welcome') {
          fail(new Error('opsh: unexpected first message from the daemon'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.off('data', onData);
        socket.off('error', fail);
        const client = new DaemonClient(socket, registration, first.clientId);
        // Anything after the welcome in the same chunk belongs to the client.
        for (const value of values.slice(1)) client.dispatch(value as ServerMessage);
        resolve(client);
      };
      socket.on('data', onData);
      socket.once('error', fail);
      socket.once('connect', () => {
        socket.write(
          encodeFrame({ type: 'hello', protocol: PROTOCOL_VERSION, token: registration.token, client: identity }),
        );
      });
    });
  }

  get closed(): boolean {
    return this.ended;
  }

  request<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    if (this.ended) {
      return Promise.reject(this.closeError ?? new Error('opsh: the daemon connection is closed'));
    }
    const id = this.nextId++;
    return new Promise<Result<M>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.write(encodeFrame({ type: 'request', id, method, params }));
    });
  }

  /** Receive one run's messages, including any that arrived before this call. */
  watchRun(runId: string, listener: RunListener): () => void {
    this.runs.set(runId, listener);
    const parked = this.orphans.get(runId);
    this.orphans.delete(runId);
    for (const message of parked?.messages ?? []) this.deliverRun(listener, message);
    return () => {
      if (this.runs.get(runId) === listener) this.runs.delete(runId);
    };
  }

  /** Interactions that belong to no watched run, such as a host password prompt. */
  onInteraction(listener: (interaction: Interaction) => void): () => void {
    this.interactionListeners.add(listener);
    return () => this.interactionListeners.delete(listener);
  }

  onInteractionResolved(listener: (interactionId: string, by?: string) => void): () => void {
    this.resolvedListeners.add(listener);
    return () => this.resolvedListeners.delete(listener);
  }

  onHosts(listener: (cwd: string, hosts: HostStatus[]) => void): () => void {
    this.hostListeners.add(listener);
    return () => this.hostListeners.delete(listener);
  }

  onNotice(listener: (text: string, tone: 'info' | 'warn' | 'error') => void): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  /** Any run started or ended, including runs of other clients. */
  onRunStatus(listener: (run: RunInfo) => void): () => void {
    this.runStatusListeners.add(listener);
    return () => this.runStatusListeners.delete(listener);
  }

  onClose(listener: (error?: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    if (this.ended) return;
    this.socket.end();
    this.end();
  }

  private onData(data: Buffer): void {
    let values: unknown[];
    try {
      values = this.decoder.push(data);
    } catch (error) {
      this.socket.destroy();
      this.end(error as Error);
      return;
    }
    for (const value of values) this.dispatch(value as ServerMessage);
  }

  private dispatch(message: ServerMessage): void {
    switch (message.type) {
      case 'response': {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.ok) pending.resolve(message.result);
        else pending.reject(new DaemonRequestError(message.error.code, message.error.message));
        return;
      }
      case 'event':
        this.routeRun(message.runId, message);
        return;
      case 'run-end':
        this.routeRun(message.run.id, message);
        return;
      case 'interaction': {
        // A run's interaction waits for that run's watcher, like its events.
        const runId = message.interaction.runId;
        if (runId) this.routeRun(runId, message);
        else for (const listener of this.interactionListeners) listener(message.interaction);
        return;
      }
      case 'interaction-resolved':
        for (const listener of this.runs.values()) listener.resolved(message.interactionId, message.by);
        for (const listener of this.resolvedListeners) listener(message.interactionId, message.by);
        return;
      case 'hosts':
        for (const listener of this.hostListeners) listener(message.cwd, message.hosts);
        return;
      case 'run-status':
        for (const listener of this.runStatusListeners) listener(message.run);
        return;
      case 'notice':
        for (const listener of this.noticeListeners) listener(message.text, message.tone);
        return;
      default:
        return;
    }
  }

  private routeRun(runId: string, message: RunMessage): void {
    const listener = this.runs.get(runId);
    if (listener) {
      this.deliverRun(listener, message);
      return;
    }
    const now = Date.now();
    for (const [id, parked] of this.orphans) {
      if (now - parked.at > ORPHAN_TTL_MS) this.orphans.delete(id);
    }
    const parked = this.orphans.get(runId) ?? { at: now, messages: [] };
    if (parked.messages.length < MAX_ORPHAN_MESSAGES) parked.messages.push(message);
    this.orphans.set(runId, parked);
  }

  private deliverRun(listener: RunListener, message: RunMessage): void {
    if (message.type === 'event') {
      const { type: _type, ...envelope } = message;
      listener.event(envelope);
    } else if (message.type === 'run-end') {
      listener.end(message.run, message.context);
    } else {
      listener.interaction(message.interaction);
    }
  }

  private end(error?: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.closeError = error ?? new Error('opsh: the daemon connection closed');
    for (const pending of this.pending.values()) pending.reject(this.closeError);
    this.pending.clear();
    for (const listener of this.closeListeners) listener(error);
  }
}
