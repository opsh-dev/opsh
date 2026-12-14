import { createHash, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { parseClientIdentity } from '../protocol/schema.js';
import { encodeSse } from '../protocol/sse.js';
import {
  MAX_BODY_BYTES,
  MAX_QUEUED_BYTES,
  type ClientIdentity,
  type ErrorCode,
  type Method,
} from '../protocol/types.js';
import { HttpClient, type HttpClients } from './client.js';
import type { SseSink } from './types.js';

const HEARTBEAT_MS = 15_000;

export class HttpFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HttpFailure';
  }
}

export function secretEqual(actual: string, expected: string): boolean {
  const a = createHash('sha256').update(actual).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export interface HttpServerOptions {
  password: string;
  clients: HttpClients;
  maxBodyBytes?: number;
  /** Validate and run one request; the HTTP layer has already authenticated it. */
  dispatch: (client: HttpClient, method: Method, params: unknown) => Promise<unknown>;
  /** Attach the global feed; returns a detach that removes only this stream. */
  openGlobalStream: (client: HttpClient, sink: SseSink) => () => void;
  /** Attach one run's feed; returns a detach that removes only this stream. */
  openRunStream: (client: HttpClient, runId: string, fromSeq: number, sink: SseSink) => () => void;
  hasRun: (runId: string) => boolean;
  log: (line: string) => void;
}

interface Route {
  method: Method;
  params: Record<string, unknown>;
}

/** Create the loopback HTTP server. Every route is authenticated. */
export function createHttpServer(options: HttpServerOptions): http.Server {
  const maxBody = options.maxBodyBytes ?? MAX_BODY_BYTES;
  return http.createServer((req, res) => {
    void handle(req, res, options, maxBody).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const failure = toFailure(error);
      sendJson(res, failure.status, { error: { code: failure.code, message: failure.message } });
    });
  });
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  options: HttpServerOptions,
  maxBody: number,
): Promise<void> {
  if (!isLoopback(req.socket.remoteAddress)) {
    throw new HttpFailure(403, 'denied', 'opsh: the daemon accepts loopback clients only');
  }
  if (!authorized(req, options.password)) {
    res.setHeader('www-authenticate', 'Basic realm="opsh"');
    throw new HttpFailure(401, 'unauthorized', 'opsh: invalid daemon password');
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const info = isInfoRequest(req, url);
  const identity = info ? optionalIdentity(req, options.clients) : requiredIdentity(req, options.clients);
  const client = identity;

  if (req.method === 'POST' && url.pathname === '/api/client/close') {
    options.clients.remove(client.id);
    res.writeHead(204).end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/event') {
    openStream(req, res, options, client, undefined, 0);
    return;
  }

  const runEvent = runEventPath(req, url);
  if (runEvent) {
    if (!options.hasRun(runEvent.runId)) {
      throw new HttpFailure(404, 'not-found', `opsh: run ${runEvent.runId} was not found`);
    }
    openStream(req, res, options, client, runEvent.runId, runEvent.fromSeq);
    return;
  }

  const route = resolveRoute(req.method ?? 'GET', url, await readJson(req, maxBody));
  if (!route) throw new HttpFailure(404, 'not-found', `opsh: no route for ${req.method} ${url.pathname}`);
  const result = await options.dispatch(client, route.method, route.params);
  sendJson(res, 200, result ?? {});
}

function isInfoRequest(req: IncomingMessage, url: URL): boolean {
  return req.method === 'GET' && url.pathname === '/api/info';
}

function requiredIdentity(req: IncomingMessage, clients: HttpClients): HttpClient {
  let raw: ClientIdentity;
  try {
    raw = parseClientIdentity(req.headers);
  } catch {
    throw new HttpFailure(400, 'bad-request', 'opsh: missing or invalid client identity headers');
  }
  return clients.getOrCreate(raw);
}

/**
 * Health checks carry the password but no client headers. They neither join
 * the client registry nor keep the daemon alive.
 */
function optionalIdentity(req: IncomingMessage, clients: HttpClients): HttpClient {
  try {
    return clients.getOrCreate(parseClientIdentity(req.headers));
  } catch {
    // Health checks are not part of the client registry: they only need the
    // password, and must not keep an idle daemon alive.
    return new HttpClient({ id: `probe_${process.pid}`, kind: 'cli', pid: process.pid, version: 'probe' });
  }
}

function authorized(req: IncomingMessage, password: string): boolean {
  const header = req.headers.authorization;
  if (!header?.startsWith('Basic ')) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const colon = decoded.indexOf(':');
  if (colon < 0) return false;
  return secretEqual(decoded.slice(colon + 1), password);
}

function isLoopback(address: string | undefined): boolean {
  return (
    address === undefined ||
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  );
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpFailure(413, 'bad-request', 'opsh: request body is too large');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new HttpFailure(413, 'bad-request', 'opsh: request body is too large');
    chunks.push(buffer);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpFailure(400, 'bad-request', 'opsh: request body is not valid JSON');
  }
}

function resolveRoute(httpMethod: string, url: URL, body: unknown): Route | undefined {
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments[0] !== 'api') return undefined;
  const object = isRecord(body) ? body : {};
  const get = (index: number): string | undefined => segments[index];
  const runId = (): string => decodeURIComponent(segments[2]!);

  if (httpMethod === 'GET' && segments.length === 2 && get(1) === 'info') {
    return { method: 'daemon.info', params: {} };
  }
  if (httpMethod === 'POST' && segments.length === 3 && get(1) === 'daemon' && get(2) === 'stop') {
    return { method: 'daemon.stop', params: object };
  }
  if (httpMethod === 'POST' && segments.length === 2 && get(1) === 'run') {
    return { method: 'run.start', params: object };
  }
  if (httpMethod === 'GET' && segments.length === 2 && get(1) === 'runs') {
    const active = url.searchParams.get('active');
    const sessionId = url.searchParams.get('sessionId');
    return {
      method: 'run.list',
      params: {
        ...(sessionId ? { sessionId } : {}),
        ...(active === 'true' || active === '1' ? { active: true } : {}),
      },
    };
  }
  if (httpMethod === 'POST' && segments.length === 4 && get(1) === 'run') {
    const action = get(3);
    if (action === 'cancel') return { method: 'run.cancel', params: { runId: runId() } };
    if (action === 'detach') return { method: 'run.detach', params: { runId: runId() } };
    if (action === 'attach') {
      return {
        method: 'run.attach',
        params: { runId: runId(), ...(object.fromSeq !== undefined ? { fromSeq: object.fromSeq } : {}) },
      };
    }
  }
  if (httpMethod === 'POST' && segments.length === 4 && get(1) === 'interaction' && get(3) === 'reply') {
    return {
      method: 'interaction.reply',
      params: { interactionId: decodeURIComponent(segments[2]!), reply: object.reply },
    };
  }
  if (httpMethod === 'POST' && segments.length === 3 && get(1) === 'hosts') {
    const action = get(2);
    if (action === 'watch') return { method: 'hosts.watch', params: object };
    if (action === 'unwatch') return { method: 'hosts.unwatch', params: object };
    if (action === 'connect') return { method: 'hosts.connect', params: object };
    if (action === 'disconnect') return { method: 'hosts.disconnect', params: object };
    if (action === 'reconnect') return { method: 'hosts.reconnect', params: object };
  }
  if (httpMethod === 'POST' && segments.length === 3 && get(1) === 'context' && get(2) === 'refresh') {
    return { method: 'context.refresh', params: object };
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function runEventPath(req: IncomingMessage, url: URL): { runId: string; fromSeq: number } | undefined {
  if (req.method !== 'GET') return undefined;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length !== 4 || segments[0] !== 'api' || segments[1] !== 'run' || segments[3] !== 'event') {
    return undefined;
  }
  const query = url.searchParams.get('fromSeq');
  const header = req.headers['last-event-id'];
  const raw = query ?? (Array.isArray(header) ? header[0] : header);
  const fromSeq = raw === undefined ? 0 : Number(raw);
  if (!Number.isInteger(fromSeq) || fromSeq < 0) {
    throw new HttpFailure(400, 'bad-request', 'opsh: fromSeq must be a non-negative integer');
  }
  return { runId: decodeURIComponent(segments[2]!), fromSeq };
}

function openStream(
  req: IncomingMessage,
  res: ServerResponse,
  options: HttpServerOptions,
  client: HttpClient,
  runId: string | undefined,
  fromSeq: number,
): void {
  let detach = (): void => {};
  const sink = new SseStream(req, res, options.log, () => detach());
  try {
    detach = runId === undefined
      ? options.openGlobalStream(client, sink)
      : options.openRunStream(client, runId, fromSeq, sink);
  } catch (error) {
    sink.close();
    throw error;
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value ?? {});
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function toFailure(error: unknown): HttpFailure {
  if (error instanceof HttpFailure) return error;
  const code = (error as { code?: string }).code as ErrorCode | undefined;
  const status: Record<ErrorCode, number> = {
    'bad-request': 400,
    unauthorized: 401,
    'protocol-mismatch': 409,
    'not-found': 404,
    busy: 409,
    denied: 403,
    internal: 500,
  };
  const message = error instanceof Error ? error.message : String(error);
  if (code !== undefined && status[code] !== undefined) return new HttpFailure(status[code], code, message);
  return new HttpFailure(500, 'internal', message);
}

/** One SSE response. Writes are dropped when the peer stops reading. */
class SseStream implements SseSink {
  closed = false;
  private readonly heartbeat: ReturnType<typeof setInterval>;

  constructor(
    req: IncomingMessage,
    private readonly res: ServerResponse,
    private readonly log: (line: string) => void,
    private readonly onClose: () => void,
  ) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    res.flushHeaders?.();
    res.write('retry: 500\n\n');
    res.socket?.setNoDelay(true);
    res.socket?.setTimeout(0);
    req.on('close', () => this.finish());
    res.on('close', () => this.finish());
    res.on('error', () => this.finish());
    this.heartbeat = setInterval(() => {
      if (this.closed) return;
      try {
        this.res.write(': ping\n\n');
      } catch {
        this.finish();
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  write(event: string, data: unknown, id?: number | string): void {
    if (this.closed) return;
    try {
      this.res.write(encodeSse({ event, data, ...(id !== undefined ? { id: String(id) } : {}) }));
    } catch {
      this.finish();
      return;
    }
    if (this.res.writableLength > MAX_QUEUED_BYTES) {
      this.log(`client is not reading; closing event stream after ${MAX_QUEUED_BYTES} bytes`);
      this.finish();
    }
  }

  close(): void {
    this.finish();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    try {
      this.res.end();
    } catch {
      // The socket may already be gone.
    }
    this.onClose();
  }
}
