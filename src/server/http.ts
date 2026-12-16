import { createHash, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  CLIENT_CLOSE_PATH,
  GLOBAL_EVENT_PATH,
  matchRoute,
  METHOD_ROUTES,
  parseRunEventPath,
} from '../protocol/routes.js';
import { parseClientIdentity } from '../protocol/schema.js';
import { MAX_BODY_BYTES, type ClientIdentity, type ErrorCode, type Method } from '../protocol/types.js';
import { ConnectedClient, type ClientRegistry } from './clients.js';
import { SseStream } from './sse.js';
import type { SseSink } from './types.js';

class HttpFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HttpFailure';
  }
}

function secretEqual(actual: string, expected: string): boolean {
  const a = createHash('sha256').update(actual).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

interface HttpServerOptions {
  password: string;
  clients: ClientRegistry;
  maxBodyBytes?: number;
  /** Validate and run one request; the HTTP layer has already authenticated it. */
  dispatch: (client: ConnectedClient, method: Method, params: unknown) => Promise<unknown>;
  /** Attach the global feed; returns a detach that removes only this stream. */
  openGlobalStream: (client: ConnectedClient, sink: SseSink) => () => void;
  /** Attach one run's feed; returns a detach that removes only this stream. */
  openRunStream: (client: ConnectedClient, runId: string, fromSeq: number, sink: SseSink) => () => void;
  hasRun: (runId: string) => boolean;
  log: (line: string) => void;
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

  if (req.method === 'POST' && url.pathname === CLIENT_CLOSE_PATH) {
    options.clients.remove(client.id);
    res.writeHead(204).end();
    return;
  }

  if (req.method === 'GET' && url.pathname === GLOBAL_EVENT_PATH) {
    openStream(req, res, options, client, undefined, 0);
    return;
  }

  const runEvent = runEventRequest(req, url);
  if (runEvent) {
    if (!options.hasRun(runEvent.runId)) {
      throw new HttpFailure(404, 'not-found', `opsh: run ${runEvent.runId} was not found`);
    }
    openStream(req, res, options, client, runEvent.runId, runEvent.fromSeq);
    return;
  }

  const route = matchRoute(req.method ?? 'GET', url, await readJson(req, maxBody));
  if (!route) throw new HttpFailure(404, 'not-found', `opsh: no route for ${req.method} ${url.pathname}`);
  const result = await options.dispatch(client, route.method, route.params);
  sendJson(res, 200, result ?? {});
}

function isInfoRequest(req: IncomingMessage, url: URL): boolean {
  const info = METHOD_ROUTES['daemon.info'];
  return req.method === info.http && url.pathname === info.path;
}

function requiredIdentity(req: IncomingMessage, clients: ClientRegistry): ConnectedClient {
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
function optionalIdentity(req: IncomingMessage, clients: ClientRegistry): ConnectedClient {
  try {
    return clients.getOrCreate(parseClientIdentity(req.headers));
  } catch {
    // Health checks are not part of the client registry: they only need the
    // password, and must not keep an idle daemon alive.
    return new ConnectedClient({ id: `probe_${process.pid}`, kind: 'cli', pid: process.pid, version: 'probe' });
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

function runEventRequest(req: IncomingMessage, url: URL): { runId: string; fromSeq: number } | undefined {
  if (req.method !== 'GET') return undefined;
  const parsed = parseRunEventPath(url.pathname);
  if (!parsed) return undefined;
  const query = url.searchParams.get('fromSeq');
  const header = req.headers['last-event-id'];
  const raw = query ?? (Array.isArray(header) ? header[0] : header);
  const fromSeq = raw === undefined ? 0 : Number(raw);
  if (!Number.isInteger(fromSeq) || fromSeq < 0) {
    throw new HttpFailure(400, 'bad-request', 'opsh: fromSeq must be a non-negative integer');
  }
  return { runId: parsed.runId, fromSeq };
}

function openStream(
  req: IncomingMessage,
  res: ServerResponse,
  options: HttpServerOptions,
  client: ConnectedClient,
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
