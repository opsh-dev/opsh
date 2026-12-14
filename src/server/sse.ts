import type { IncomingMessage, ServerResponse } from 'node:http';
import { encodeSse } from '../protocol/sse.js';
import { MAX_QUEUED_BYTES } from '../protocol/types.js';
import type { SseSink } from './types.js';

const HEARTBEAT_MS = 15_000;

/**
 * One SSE response. Writes are dropped when the peer stops reading, and a
 * heartbeat keeps the connection observable to the client and any proxy.
 */
export class SseStream implements SseSink {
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
