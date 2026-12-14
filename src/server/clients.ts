import { clientLabel } from '../protocol/schema.js';
import type { ClientIdentity, ClientKind, ServerMessage } from '../protocol/types.js';
import type { ClientHandle, SseSink } from './types.js';

const GLOBAL = '';
const MAX_PENDING_MESSAGES = 1_000;

interface PendingWrite {
  event: string;
  data: unknown;
  id?: number;
}

/**
 * One client across its HTTP requests and SSE streams. Requests are stateless,
 * so the stable `x-opsh-client-id` chooses this object; it owns the run and
 * host attachments that the rest of the daemon routes against.
 */
export class ConnectedClient implements ClientHandle {
  readonly id: string;
  readonly kind: ClientKind;
  readonly label: string;
  closed = false;
  lastSeen = Date.now();
  private readonly sinks = new Map<string, SseSink>();
  /**
   * Interactions raised between a request and the SSE stream that will carry
   * them. Run events do not need this: `run.attach` replays them from the run
   * buffer, and `run-end` is replayed by the stream once the run is finished.
   */
  private readonly pending = new Map<string, PendingWrite[]>();
  private pendingCount = 0;

  constructor(identity: ClientIdentity) {
    this.id = identity.id;
    this.kind = identity.kind;
    this.label = clientLabel(identity);
  }

  get openStreams(): number {
    return this.sinks.size;
  }

  touch(): void {
    this.lastSeen = Date.now();
  }

  /** Replace this client's stream for a run (or the global feed) and return a detach. */
  attachSink(runId: string | undefined, sink: SseSink): () => void {
    const key = runId ?? GLOBAL;
    const previous = this.sinks.get(key);
    if (previous && previous !== sink) previous.close();
    this.sinks.set(key, sink);
    const queued = this.pending.get(key);
    if (queued) {
      this.pending.delete(key);
      this.pendingCount -= queued.length;
      for (const item of queued) sink.write(item.event, item.data, item.id);
    }
    this.touch();
    return () => {
      if (this.sinks.get(key) === sink) this.sinks.delete(key);
    };
  }

  send(message: ServerMessage): void {
    switch (message.type) {
      case 'event': {
        const { type: _type, ...envelope } = message;
        this.write(message.runId, 'event', envelope, message.seq);
        return;
      }
      case 'run-end':
        this.write(message.run.id, 'run-end', {
          run: message.run,
          ...(message.context ? { context: message.context } : {}),
        });
        return;
      case 'interaction':
        this.write(message.interaction.runId, 'interaction', message.interaction);
        return;
      case 'interaction-resolved': {
        const data = {
          interactionId: message.interactionId,
          ...(message.by ? { by: message.by } : {}),
        };
        // Pending keys cover a dialog handed out by attach but not yet carried
        // by an open stream; open sinks cover everything already delivered.
        const keys = new Set([...this.sinks.keys(), ...this.pending.keys()]);
        for (const key of keys) this.writeKey(key, 'interaction-resolved', data);
        return;
      }
      case 'hosts':
        this.write(GLOBAL, 'hosts', { cwd: message.cwd, hosts: message.hosts });
        return;
      case 'run-status':
        this.write(GLOBAL, 'run-status', message.run);
        return;
      case 'notice':
        this.write(GLOBAL, 'notice', { text: message.text, tone: message.tone });
        return;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const sink of this.sinks.values()) sink.close();
    this.sinks.clear();
    this.pending.clear();
    this.pendingCount = 0;
  }

  private write(runId: string | undefined, event: string, data: unknown, id?: number): void {
    this.writeKey(runId ?? GLOBAL, event, data, id);
  }

  private writeKey(key: string, event: string, data: unknown, id?: number): void {
    const sink = this.sinks.get(key);
    if (!sink) {
      if (
        this.pendingCount < MAX_PENDING_MESSAGES &&
        (event === 'interaction' || event === 'interaction-resolved')
      ) {
        const queue = this.pending.get(key) ?? [];
        queue.push({ event, data, ...(id !== undefined ? { id } : {}) });
        this.pending.set(key, queue);
        this.pendingCount += 1;
      }
      return;
    }
    if (sink.closed) {
      this.sinks.delete(key);
      return;
    }
    sink.write(event, data, id);
  }
}

export interface ClientRegistryHooks {
  /** A client id was seen for the first time. */
  onNew?(client: ConnectedClient): void;
  /** A client was removed explicitly or expired; its attachments are gone. */
  onGone?(client: ConnectedClient): void;
}

/** The clients this daemon has seen, keyed by their self-assigned id. */
export class ClientRegistry {
  private readonly clients = new Map<string, ConnectedClient>();

  constructor(private readonly hooks: ClientRegistryHooks = {}) {}

  get size(): number {
    return this.clients.size;
  }

  all(): ConnectedClient[] {
    return [...this.clients.values()];
  }

  get(id: string): ConnectedClient | undefined {
    return this.clients.get(id);
  }

  getOrCreate(identity: ClientIdentity): ConnectedClient {
    const existing = this.clients.get(identity.id);
    if (existing && !existing.closed) {
      existing.touch();
      return existing;
    }
    const client = new ConnectedClient(identity);
    this.clients.set(identity.id, client);
    this.hooks.onNew?.(client);
    return client;
  }

  remove(id: string): void {
    const client = this.clients.get(id);
    if (!client) return;
    this.clients.delete(id);
    client.close();
    this.hooks.onGone?.(client);
  }

  closeAll(): void {
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }

  /** Drop clients whose last request or stream ended a while ago. */
  prune(maxIdleMs: number): void {
    const now = Date.now();
    for (const client of [...this.clients.values()]) {
      if (client.openStreams > 0 || now - client.lastSeen < maxIdleMs) continue;
      this.remove(client.id);
    }
  }
}
