/** Default hard ceiling for each captured stdout/stderr stream. */
export const DEFAULT_MAX_CAPTURE_BYTES = 1_048_576;

function takeStart(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  return bytes.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, '');
}

function takeEnd(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  return bytes.subarray(bytes.length - maxBytes).toString('utf8').replace(/^\uFFFD/, '');
}

function omissionNote(omittedBytes: number): string {
  return `\n… [${omittedBytes} bytes omitted from captured output; increase app.maxCaptureBytes or run a narrower command] …\n`;
}

/**
 * Keeps a bounded head and tail of a byte stream. The head makes the beginning
 * of a command's output visible and the tail keeps the newest lines, while the
 * middle is dropped so a hostile or very verbose host cannot exhaust memory.
 */
export class CappedText {
  private readonly head: string[] = [];
  private readonly tail: string[] = [];
  private readonly headLimit: number;
  private readonly tailLimit: number;
  private headBytes = 0;
  private tailBytes = 0;
  totalBytes = 0;

  constructor(maxBytes = DEFAULT_MAX_CAPTURE_BYTES) {
    const cap = Math.max(1, Math.floor(maxBytes));
    this.headLimit = Math.max(1, Math.floor(cap * 0.6));
    this.tailLimit = Math.max(0, cap - this.headLimit);
  }

  append(chunk: string): void {
    if (!chunk) return;
    this.totalBytes += Buffer.byteLength(chunk, 'utf8');
    let rest = chunk;
    const headRoom = this.headLimit - this.headBytes;
    if (headRoom > 0) {
      const headPart = takeStart(rest, headRoom);
      if (headPart) {
        this.head.push(headPart);
        this.headBytes += Buffer.byteLength(headPart, 'utf8');
        rest = rest.slice(headPart.length);
      }
    }
    if (!rest) return;
    this.tail.push(rest);
    this.tailBytes += Buffer.byteLength(rest, 'utf8');
    this.trimTail();
  }

  get truncated(): boolean {
    return this.totalBytes > this.headBytes + this.tailBytes;
  }

  get text(): string {
    const head = this.head.join('');
    const tail = this.tail.join('');
    if (!this.truncated) return `${head}${tail}`;
    const retained = this.headBytes + this.tailBytes;
    return `${omissionNote(this.totalBytes - retained)}${head}${tail}`;
  }

  private trimTail(): void {
    while (this.tailBytes > this.tailLimit && this.tail.length > 0) {
      const first = this.tail[0]!;
      const firstBytes = Buffer.byteLength(first, 'utf8');
      const excess = this.tailBytes - this.tailLimit;
      if (firstBytes <= excess) {
        this.tail.shift();
        this.tailBytes -= firstBytes;
        continue;
      }
      // Drop only the front of the oldest tail chunk; the newer chunks remain.
      const kept = takeEnd(first, firstBytes - excess);
      this.tail[0] = kept;
      this.tailBytes = this.tailBytes - firstBytes + Buffer.byteLength(kept, 'utf8');
      break;
    }
  }
}
