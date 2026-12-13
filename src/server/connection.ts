import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';
import { encodeFrame, FrameDecoder } from '../protocol/framing.js';
import { clientLabel, isMethod, parseHello, parseParams, requestSchema } from '../protocol/schema.js';
import {
  PROTOCOL_VERSION,
  type ClientKind,
  type ErrorCode,
  type Method,
  type ServerMessage,
  type WireError,
} from '../protocol/types.js';
import type { ClientHandle } from './types.js';

/** A client must authenticate this soon after connecting. */
const HELLO_TIMEOUT_MS = 5_000;
/** A client that stops reading is dropped rather than buffered without bound. */
const MAX_QUEUED_BYTES = 64 * 1024 * 1024;

export class RequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

export interface ConnectionOptions {
  token: string;
  version: string;
  pid: number;
  dispatch: (client: ClientConnection, method: Method, params: unknown) => Promise<unknown>;
  /** Map a thrown error to a wire error; messages must already be safe to show. */
  toWireError: (error: unknown) => WireError;
  onAuthenticated: (client: ClientConnection) => void;
  onClose: (client: ClientConnection) => void;
  log: (line: string) => void;
}

export function secretEqual(actual: string, expected: string): boolean {
  const a = createHash('sha256').update(actual).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** One socket: hello and token check, then framed requests and server messages. */
export class ClientConnection implements ClientHandle {
  readonly id = `cl_${randomUUID()}`;
  kind: ClientKind = 'cli';
  label = 'unauthenticated';
  private authenticated = false;
  private ended = false;
  private readonly decoder = new FrameDecoder();
  private readonly helloTimer: ReturnType<typeof setTimeout>;

  constructor(
    private readonly socket: Socket,
    private readonly options: ConnectionOptions,
  ) {
    this.helloTimer = setTimeout(() => this.fatal('unauthorized', 'opsh: no hello received'), HELLO_TIMEOUT_MS);
    this.helloTimer.unref?.();
    socket.on('data', (data: Buffer) => this.onData(data));
    socket.on('error', () => this.end());
    socket.on('close', () => this.end());
  }

  get closed(): boolean {
    return this.ended;
  }

  send(message: ServerMessage): void {
    this.sendFrame(encodeFrame(message));
  }

  sendFrame(frame: string): void {
    if (this.ended || !this.authenticated) return;
    this.socket.write(frame);
    if (this.socket.writableLength > MAX_QUEUED_BYTES) {
      this.options.log(`${this.label}: not reading; disconnecting`);
      this.socket.destroy();
      this.end();
    }
  }

  /** Close gracefully: flush what is queued, then end. */
  close(): void {
    if (this.ended) return;
    this.socket.end();
  }

  private onData(data: Buffer): void {
    let values: unknown[];
    try {
      values = this.decoder.push(data);
    } catch (error) {
      this.fatal('bad-request', (error as Error).message);
      return;
    }
    for (const value of values) {
      if (this.ended) return;
      if (!this.authenticated) this.onHello(value);
      else this.onRequest(value);
    }
  }

  private onHello(value: unknown): void {
    let hello: ReturnType<typeof parseHello>;
    try {
      hello = parseHello(value);
    } catch {
      this.fatal('unauthorized', 'opsh: expected a hello message');
      return;
    }
    if (!secretEqual(hello.token, this.options.token)) {
      this.options.log('connection refused: invalid token');
      this.fatal('unauthorized', 'opsh: invalid daemon token');
      return;
    }
    if (hello.protocol !== PROTOCOL_VERSION) {
      this.fatal(
        'protocol-mismatch',
        `opsh: this daemon speaks protocol ${PROTOCOL_VERSION} (opsh ${this.options.version}); the client speaks ${hello.protocol}. Restart it with "opsh daemon stop" and "opsh daemon start".`,
      );
      return;
    }
    clearTimeout(this.helloTimer);
    this.authenticated = true;
    this.kind = hello.client.kind;
    this.label = clientLabel(hello.client);
    this.send({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      version: this.options.version,
      pid: this.options.pid,
      clientId: this.id,
    });
    this.options.onAuthenticated(this);
  }

  private onRequest(value: unknown): void {
    const parsed = requestSchema.safeParse(value);
    if (!parsed.success) {
      this.fatal('bad-request', 'opsh: malformed request');
      return;
    }
    const { id, method, params } = parsed.data;
    const reply = async (): Promise<unknown> => {
      if (!isMethod(method)) throw new RequestError('bad-request', `unknown method "${method}"`);
      let validated: unknown;
      try {
        validated = parseParams(method, params);
      } catch (error) {
        throw new RequestError('bad-request', (error as Error).message);
      }
      return this.options.dispatch(this, method, validated);
    };
    reply().then(
      (result) => this.send({ type: 'response', id, ok: true, result: result ?? {} }),
      (error: unknown) => this.send({ type: 'response', id, ok: false, error: this.options.toWireError(error) }),
    );
  }

  private fatal(code: ErrorCode, message: string): void {
    if (this.ended) return;
    // Written directly: an unauthenticated client gets this and nothing else.
    this.socket.end(encodeFrame({ type: 'fatal', error: { code, message } } satisfies ServerMessage));
    this.end();
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.helloTimer);
    if (this.authenticated) this.options.onClose(this);
  }
}
