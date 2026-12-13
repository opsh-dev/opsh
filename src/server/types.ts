import type { ClientKind, ServerMessage } from '../protocol/types.js';

/** One authenticated client connection, as the daemon's services see it. */
export interface ClientHandle {
  readonly id: string;
  readonly kind: ClientKind;
  /** For audit records and run listings, for example `tui pid 4242`. */
  readonly label: string;
  readonly closed: boolean;
  send(message: ServerMessage): void;
  /** Send an already-encoded frame; used to fan one event out to many clients. */
  sendFrame(frame: string): void;
}
