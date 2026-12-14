import http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';

export interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface HttpRequestOptions {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

/** One buffered JSON request. The daemon is loopback-only and plain HTTP. */
export function requestHttp(url: string, options: HttpRequestOptions): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body));
    const req = http.request(
      url,
      {
        method: options.method,
        headers: {
          ...options.headers,
          ...(payload ? { 'content-length': String(payload.length) } : {}),
        },
        timeout: options.timeoutMs ?? 120_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export interface HttpStreamResult {
  /** 200 when the stream was accepted; an error status otherwise. */
  status: number;
  /** Response body when the status is not 200. */
  body?: Buffer;
}

export interface HttpStream {
  promise: Promise<HttpStreamResult>;
  abort(): void;
}

/**
 * Open a streaming GET. `onData` receives body chunks as they arrive; the
 * promise resolves when the response ends and rejects on a socket error.
 */
export function openHttpStream(
  url: string,
  headers: Record<string, string>,
  onData: (chunk: Buffer) => void,
): HttpStream {
  let request: http.ClientRequest | undefined;
  let aborted = false;
  const promise = new Promise<HttpStreamResult>((resolve, reject) => {
    request = http.request(url, { method: 'GET', headers, timeout: 0 }, (res) => {
      if (res.statusCode !== 200) {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        res.on('error', reject);
        return;
      }
      res.on('data', (chunk: Buffer) => onData(Buffer.from(chunk)));
      res.on('end', () => resolve({ status: 200 }));
      res.on('error', reject);
    });
    request.on('error', (error) => {
      if (aborted) resolve({ status: 0 });
      else reject(error);
    });
    request.end();
  });
  return {
    promise,
    abort: () => {
      aborted = true;
      request?.destroy();
    },
  };
}
