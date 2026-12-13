import { MAX_FRAME_BYTES } from './types.js';

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

/** One newline-terminated JSON value. */
export function encodeFrame(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

/**
 * Splits a byte stream into newline-delimited JSON values. A frame larger than
 * `maxBytes`, or one that is not valid JSON, is a protocol error: the caller
 * closes the connection rather than trying to resynchronize.
 */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private pending = 0;

  constructor(private readonly maxBytes = MAX_FRAME_BYTES) {}

  /** Feed bytes; returns every complete value they finish. */
  push(data: Buffer): unknown[] {
    const values: unknown[] = [];
    let start = 0;
    for (;;) {
      const newline = data.indexOf(0x0a, start);
      if (newline < 0) break;
      const part = data.subarray(start, newline);
      if (this.pending + part.length > this.maxBytes) throw this.tooLarge();
      const line = this.chunks.length > 0 ? Buffer.concat([...this.chunks, part]) : part;
      this.chunks = [];
      this.pending = 0;
      start = newline + 1;
      if (line.length === 0) continue;
      try {
        values.push(JSON.parse(line.toString('utf8')));
      } catch {
        throw new FrameError('opsh: received a frame that is not valid JSON');
      }
    }
    if (start < data.length) {
      const rest = data.subarray(start);
      this.pending += rest.length;
      if (this.pending > this.maxBytes) throw this.tooLarge();
      // Copy: the caller may reuse the buffer it passed in.
      this.chunks.push(Buffer.from(rest));
    }
    return values;
  }

  private tooLarge(): FrameError {
    return new FrameError(`opsh: received a frame larger than ${this.maxBytes} bytes`);
  }
}
