import { MAX_BODY_BYTES } from './types.js';

/**
 * Server-sent events. The daemon pushes run events, interactions, host status,
 * and notices over one HTTP response per stream; the client parses the same
 * `event:`/`data:` framing here.
 */
export interface SseMessage {
  event: string;
  data: unknown;
  id?: string;
}

export class SseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SseError';
  }
}

/** One event, ready to write to an SSE response. */
export function encodeSse(message: SseMessage): string {
  const lines: string[] = [];
  if (message.id !== undefined) lines.push(`id: ${message.id}`);
  lines.push(`event: ${message.event}`);
  lines.push(`data: ${JSON.stringify(message.data)}`);
  return `${lines.join('\n')}\n\n`;
}

/**
 * Incremental parser for one SSE response. Frames are separated by a blank
 * line; `data:` lines join with a newline. A frame larger than `maxBytes` or
 * one whose data is not valid JSON is a protocol error.
 */
export class SseDecoder {
  private event = '';
  private id: string | undefined;
  private data: string[] = [];
  private buffer = '';
  /** Bytes seen in the current frame, including completed lines. */
  private frameSize = 0;

  constructor(private readonly maxBytes = MAX_BODY_BYTES) {}

  /** Feed text; returns every complete message it finishes. */
  push(text: string): SseMessage[] {
    this.buffer += text;
    const messages: SseMessage[] = [];
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      const raw = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      this.frameSize += raw.length + 1;
      if (this.frameSize > this.maxBytes) throw this.tooLarge();
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      const message = this.consume(line);
      if (message) messages.push(message);
    }
    if (this.frameSize + this.buffer.length > this.maxBytes) throw this.tooLarge();
    return messages;
  }

  private consume(line: string): SseMessage | undefined {
    if (line === '') {
      const message = this.frame();
      this.frameSize = 0;
      return message;
    }
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') this.event = value;
    else if (field === 'id') this.id = value;
    else if (field === 'data') this.data.push(value);
    // `retry` and unknown fields are ignored.
    return undefined;
  }

  private frame(): SseMessage | undefined {
    if (this.data.length === 0) {
      this.event = '';
      this.id = undefined;
      return undefined;
    }
    const event = this.event || 'message';
    const id = this.id;
    const data = this.data.join('\n');
    this.event = '';
    this.id = undefined;
    this.data = [];
    try {
      return { event, data: JSON.parse(data) as unknown, ...(id ? { id } : {}) };
    } catch {
      throw new SseError(`opsh: received an SSE frame that is not valid JSON (${event})`);
    }
  }

  private tooLarge(): SseError {
    return new SseError(`opsh: received an SSE frame larger than ${this.maxBytes} bytes`);
  }
}
