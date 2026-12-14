import type { ClientKind, ServerMessage } from '../protocol/types.js';

/** One authenticated client, as the daemon's services see it. */
export interface ClientHandle {
  readonly id: string;
  readonly kind: ClientKind;
  /** For audit records and run listings, for example `tui pid 4242`. */
  readonly label: string;
  readonly closed: boolean;
  send(message: ServerMessage): void;
  /** Attach one open SSE stream; the HTTP client implements this. */
  attachSink?(runId: string | undefined, sink: SseSink): () => void;
}

/** One open server-sent-events response. */
export interface SseSink {
  readonly closed: boolean;
  write(event: string, data: unknown, id?: number | string): void;
  close(): void;
}
