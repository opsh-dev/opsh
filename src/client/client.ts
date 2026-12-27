import { randomUUID } from 'node:crypto';
import type { ConversationContextSnapshot } from '../schema/session.js';
import { OPSH_VERSION } from '../config/defaults.js';
import { basicAuth, clientHeaders } from '../protocol/auth.js';
import {
  CLIENT_CLOSE_PATH,
  globalEventPath,
  requestFor,
  runEventPath,
} from '../protocol/routes.js';
import { probeDaemon } from '../protocol/health.js';
import { openHttpStream, requestHttp } from '../protocol/transport.js';
import { SseDecoder, type SseMessage } from '../protocol/sse.js';
import { terminalSafe, terminalSafeDeep } from '../util/terminalText.js';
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
} from '../protocol/types.js';

/** Events for one run, in order. */
export interface RunListener {
  event(envelope: EventEnvelope): void;
  end(run: RunInfo, context?: ConversationContextSnapshot): void;
  interaction(interaction: Interaction): void;
  resolved(interactionId: string, by?: string): void;
}

/** A request that took longer than this is treated as a lost daemon. */
const REQUEST_TIMEOUT_MS = 120_000;
const RECONNECT_BASE_MS = 250;
const RECONNECT_MAX_MS = 5_000;

export class DaemonRequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DaemonRequestError';
  }
}

export class DaemonTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DaemonTransportError';
  }
}

export function protocolMismatch(registration: DaemonRegistration, protocol: number): string {
  return `opsh: the running daemon (pid ${registration.pid}, opsh ${registration.version}) speaks protocol ${protocol}; this opsh speaks ${PROTOCOL_VERSION}. Run "opsh daemon restart --wait" to replace it once its active runs finish.`;
}

export function clientIdentity(kind: ClientKind): ClientIdentity {
  return { id: `cl_${randomUUID()}`, kind, pid: process.pid, version: OPSH_VERSION };
}

interface StreamHandle {
  stop(): void;
}

/**
 * One authenticated connection to the daemon. Requests are ordinary HTTP
 * calls; run events, interactions, host status, and notices arrive over
 * server-sent events. The stable client id lets the daemon keep one attachment
 * set across independent requests.
 */
export class DaemonClient {
  private readonly baseUrl: string;
  private readonly auth: string;
  private readonly headers: Record<string, string>;
  private readonly runs = new Map<string, RunListener>();
  private readonly runStreams = new Map<string, StreamHandle>();
  private global?: StreamHandle;
  private readonly interactionListeners = new Set<(interaction: Interaction) => void>();
  private readonly resolvedListeners = new Set<(interactionId: string, by?: string) => void>();
  private readonly hostListeners = new Set<(cwd: string, hosts: HostStatus[]) => void>();
  private readonly noticeListeners = new Set<(text: string, tone: 'info' | 'warn' | 'error') => void>();
  private readonly runStatusListeners = new Set<(run: RunInfo) => void>();
  private readonly closeListeners = new Set<(error?: Error) => void>();
  private readonly connectionListeners = new Set<(connected: boolean) => void>();
  /** Whether the global event stream is delivering; undefined until it first opens or fails. */
  private streaming?: boolean;
  private ended = false;
  private closeError?: Error;

  private constructor(
    readonly registration: DaemonRegistration,
    readonly identity: ClientIdentity,
  ) {
    this.baseUrl = registration.url.replace(/\/+$/, '');
    this.auth = basicAuth(registration.password);
    this.headers = clientHeaders(identity);
  }

  /** Probe the daemon and create a client, refusing a protocol mismatch. */
  static async connect(
    registration: DaemonRegistration,
    identity: ClientIdentity,
    timeoutMs = 3_000,
  ): Promise<DaemonClient> {
    const info = await probeDaemon(registration, timeoutMs);
    if (!info) {
      throw new DaemonTransportError(`opsh: could not reach the daemon at ${registration.url}`);
    }
    if (info.protocol !== PROTOCOL_VERSION) {
      throw new DaemonRequestError(
        'protocol-mismatch',
        protocolMismatch(registration, info.protocol),
      );
    }
    return new DaemonClient(registration, identity);
  }

  get closed(): boolean {
    return this.ended;
  }

  request<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    if (this.ended) {
      return Promise.reject(this.closeError ?? new Error('opsh: the daemon connection is closed'));
    }
    return this.dispatch(method, params) as Promise<Result<M>>;
  }

  /** Register one run's listener. The stream opens in `subscribeRun`. */
  watchRun(runId: string, listener: RunListener): () => void {
    this.runs.set(runId, listener);
    return () => {
      if (this.runs.get(runId) === listener) this.runs.delete(runId);
    };
  }

  /** Open (or replace) the SSE feed for a watched run. */
  subscribeRun(runId: string, fromSeq: number): () => void {
    this.runStreams.get(runId)?.stop();
    let sequence = fromSeq;
    let handle: StreamHandle | undefined;
    let wrapped: StreamHandle | undefined;
    const finish = (run: RunInfo, context?: ConversationContextSnapshot): void => {
      queueMicrotask(() => {
        if (wrapped && this.runStreams.get(runId) === wrapped) this.runStreams.delete(runId);
        handle?.stop();
      });
      this.runs.get(runId)?.end(run, context);
    };
    handle = this.stream(
      () => runEventPath(runId, sequence),
      (message) => {
        const listener = this.runs.get(runId);
        if (!listener) return;
        if (message.event === 'event') {
          const envelope = message.data as EventEnvelope;
          if (envelope.seq > sequence) sequence = envelope.seq;
          listener.event(envelope);
          return;
        }
        if (message.event === 'run-end') {
          const data = message.data as { run: RunInfo; context?: ConversationContextSnapshot };
          finish(data.run, data.context);
          return;
        }
        if (message.event === 'interaction') {
          listener.interaction(message.data as Interaction);
          return;
        }
        if (message.event === 'interaction-resolved') {
          const data = message.data as { interactionId: string; by?: string };
          listener.resolved(data.interactionId, data.by);
          return;
        }
        if (message.event === 'fatal') {
          const data = message.data as { message: string };
          finish(failedRun(runId, data.message));
        }
      },
    );
    wrapped = {
      stop: () => {
        handle?.stop();
        if (wrapped && this.runStreams.get(runId) === wrapped) this.runStreams.delete(runId);
      },
    };
    this.runStreams.set(runId, wrapped);
    return () => {
      if (wrapped && this.runStreams.get(runId) === wrapped) this.runStreams.delete(runId);
      handle?.stop();
    };
  }

  /** Interactions not attached to a watched run, such as a host password prompt. */
  onInteraction(listener: (interaction: Interaction) => void): () => void {
    this.interactionListeners.add(listener);
    this.ensureGlobal();
    return () => {
      this.interactionListeners.delete(listener);
      this.maybeGlobal();
    };
  }

  onInteractionResolved(listener: (interactionId: string, by?: string) => void): () => void {
    this.resolvedListeners.add(listener);
    this.ensureGlobal();
    return () => {
      this.resolvedListeners.delete(listener);
      this.maybeGlobal();
    };
  }

  onHosts(listener: (cwd: string, hosts: HostStatus[]) => void): () => void {
    this.hostListeners.add(listener);
    this.ensureGlobal();
    return () => {
      this.hostListeners.delete(listener);
      this.maybeGlobal();
    };
  }

  onNotice(listener: (text: string, tone: 'info' | 'warn' | 'error') => void): () => void {
    this.noticeListeners.add(listener);
    this.ensureGlobal();
    return () => {
      this.noticeListeners.delete(listener);
      this.maybeGlobal();
    };
  }

  /** Any run started or ended, including runs of other clients. */
  onRunStatus(listener: (run: RunInfo) => void): () => void {
    this.runStatusListeners.add(listener);
    this.ensureGlobal();
    return () => {
      this.runStatusListeners.delete(listener);
      this.maybeGlobal();
    };
  }

  onClose(listener: (error?: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  /**
   * The global event stream dropped and is being retried (`false`), or is
   * delivering again (`true`). Giving up is reported by `onClose` instead.
   */
  onConnection(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  private setStreaming(connected: boolean): void {
    if (this.streaming === connected) return;
    this.streaming = connected;
    for (const listener of this.connectionListeners) listener(connected);
  }

  close(): void {
    if (this.ended) return;
    // Best effort: the daemon removes the client and its watcher entries now.
    void requestHttp(`${this.baseUrl}${CLIENT_CLOSE_PATH}`, {
      method: 'POST',
      headers: { ...this.headers, authorization: this.auth },
      timeoutMs: 1_000,
    }).catch(() => {});
    this.end();
  }

  private async dispatch<M extends Method>(method: M, params: Params<M>): Promise<unknown> {
    const request = requestFor(method, params);
    return this.json(request.http, request.path, request.body);
  }

  private async json(httpMethod: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = {
      ...this.headers,
      authorization: this.auth,
      accept: 'application/json',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await requestHttp(`${this.baseUrl}${path}`, {
        method: httpMethod,
        headers,
        ...(body !== undefined ? { body } : {}),
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure = new DaemonTransportError(`opsh: the daemon did not answer (${message})`);
      this.end(failure);
      throw failure;
    }
    if (response.status < 200 || response.status >= 300) {
      const failure = readError(response.status, response.body);
      if (response.status === 401) this.end(failure);
      throw failure;
    }
    if (response.status === 204 || response.body.length === 0) return {};
    try {
      return displaySafe(JSON.parse(response.body.toString('utf8')) as unknown);
    } catch {
      throw new DaemonRequestError('internal', 'opsh: the daemon returned invalid JSON');
    }
  }

  /**
   * One SSE subscription with reconnect. `path` is re-evaluated for every
   * attempt so a run stream can resume from the last delivered sequence.
   */
  private stream(
    path: () => string,
    onMessage: (message: SseMessage) => void,
    onConnection?: (connected: boolean) => void,
  ): StreamHandle {
    let current: ReturnType<typeof openHttpStream> | undefined;
    let stopped = false;
    const loop = async (): Promise<void> => {
      let attempt = 0;
      let failures = 0;
      while (!stopped && !this.ended) {
        try {
          const decoder = new SseDecoder();
          const text = new TextDecoder();
          const subscription = openHttpStream(
            `${this.baseUrl}${path()}`,
            {
              ...this.headers,
              authorization: this.auth,
              accept: 'text/event-stream',
            },
            (chunk) => {
              // The server writes a preamble at once, so data proves the stream is open.
              if (!stopped && !this.ended) onConnection?.(true);
              for (const message of decoder.push(text.decode(chunk, { stream: true }))) {
                onMessage({ ...message, data: displaySafe(message.data, message.event === 'interaction') });
              }
            },
          );
          current = subscription;
          const result = await subscription.promise;
          if (stopped || this.ended) return;
          if (result.status !== 200) {
            const failure = readError(result.status, result.body);
            if (result.status === 401) {
              this.end(failure);
              return;
            }
            if (result.status === 404) {
              onMessage({ event: 'fatal', data: { code: failure.code, message: failure.message } });
              return;
            }
            throw failure;
          }
          attempt = 0;
          failures = 0;
        } catch (error) {
          if (stopped || this.ended) return;
          if (error instanceof DaemonRequestError && error.code === 'unauthorized') {
            this.end(error);
            return;
          }
          failures += 1;
        }
        if (stopped || this.ended) return;
        if (failures >= 5) {
          this.end(new DaemonTransportError('opsh: lost the connection to the daemon'));
          return;
        }
        onConnection?.(false);
        attempt += 1;
        await delay(Math.min(RECONNECT_BASE_MS * attempt, RECONNECT_MAX_MS));
      }
    };
    void loop();
    return {
      stop: () => {
        stopped = true;
        current?.abort();
      },
    };
  }

  private ensureGlobal(): void {
    if (this.global || this.ended) return;
    this.global = this.stream(
      () => globalEventPath(),
      (message) => this.dispatchGlobal(message),
      (connected) => this.setStreaming(connected),
    );
  }

  private maybeGlobal(): void {
    const wanted =
      this.interactionListeners.size +
        this.resolvedListeners.size +
        this.hostListeners.size +
        this.noticeListeners.size +
        this.runStatusListeners.size >
      0;
    if (wanted || !this.global) return;
    this.global.stop();
    this.global = undefined;
  }

  private dispatchGlobal(message: SseMessage): void {
    switch (message.event) {
      case 'hosts': {
        const data = message.data as { cwd: string; hosts: HostStatus[] };
        for (const listener of this.hostListeners) listener(data.cwd, data.hosts);
        return;
      }
      case 'run-status':
        for (const listener of this.runStatusListeners) listener(message.data as RunInfo);
        return;
      case 'notice': {
        const data = message.data as { text: string; tone: 'info' | 'warn' | 'error' };
        for (const listener of this.noticeListeners) listener(data.text, data.tone);
        return;
      }
      case 'interaction': {
        const interaction = message.data as Interaction;
        if (interaction.runId) {
          this.runs.get(interaction.runId)?.interaction(interaction);
        } else {
          for (const listener of this.interactionListeners) listener(interaction);
        }
        return;
      }
      case 'interaction-resolved': {
        const data = message.data as { interactionId: string; by?: string };
        for (const listener of this.runs.values()) listener.resolved(data.interactionId, data.by);
        for (const listener of this.resolvedListeners) listener(data.interactionId, data.by);
        return;
      }
      case 'fatal': {
        const data = message.data as { message: string };
        this.end(new DaemonRequestError('internal', data.message));
        return;
      }
    }
  }

  private end(error?: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.closeError = error ?? new Error('opsh: the daemon connection closed');
    for (const handle of this.runStreams.values()) handle.stop();
    this.runStreams.clear();
    this.global?.stop();
    this.global = undefined;
    for (const listener of this.closeListeners) listener(error);
  }
}

/** The conversation snapshot is model context, restored as-is; it is not displayed from here. */
const KEEP_RAW = new Set(['context']);
/** Approval and secret prompts show every control character instead of dropping any. */
const SHOW_CONTROLS = new Set(['interaction', 'interactions']);

/**
 * Everything the daemon sends is displayed: host output, model text, notices,
 * host errors, and prompts. Make it terminal-safe once, at the boundary.
 */
function displaySafe(data: unknown, prompt = false): unknown {
  return terminalSafeDeep(data, { keep: KEEP_RAW, visibleKeys: SHOW_CONTROLS, visible: prompt });
}

function readError(status: number, body?: Buffer): DaemonRequestError {
  try {
    const parsed = JSON.parse(body?.toString('utf8') ?? '') as { error?: { code?: ErrorCode; message?: string } };
    return new DaemonRequestError(
      parsed.error?.code ?? 'internal',
      terminalSafe(parsed.error?.message ?? `opsh: the daemon answered HTTP ${status}`),
    );
  } catch {
    return new DaemonRequestError('internal', `opsh: the daemon answered HTTP ${status}`);
  }
}

function failedRun(runId: string, error: string): RunInfo {
  return {
    id: runId,
    kind: 'prompt',
    label: 'run',
    cwd: '',
    targetHosts: [],
    mode: 'build',
    status: 'failed',
    startedAt: new Date().toISOString(),
    attached: 0,
    pending: 0,
    startedBy: 'daemon',
    error,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
