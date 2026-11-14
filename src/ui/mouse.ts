/**
 * Ink does not expose mouse events, so opsh enables SGR mouse reporting and
 * reads wheel sequences from stdin. Only the wheel is used; button and motion
 * sequences are ignored. This parser is chunk-safe because terminals may split
 * an escape sequence across reads.
 */
export interface WheelParseResult {
  /** Incomplete sequence to prepend to the next chunk. */
  carry: string;
  /** -1 for wheel up, 1 for wheel down. */
  directions: number[];
}

const MOUSE_SEQUENCE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

export function parseWheelEvents(text: string, carry = ''): WheelParseResult {
  const combined = carry + text;
  const directions: number[] = [];
  let end = 0;

  MOUSE_SEQUENCE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MOUSE_SEQUENCE.exec(combined)) !== null) {
    const button = Number(match[1]);
    const action = match[4];
    // 64 = wheel up, 65 = wheel down, 66/67 = horizontal wheel.
    if (action === 'M' && (button & 64) !== 0 && (button & 2) === 0) {
      directions.push((button & 1) === 0 ? -1 : 1);
    }
    end = MOUSE_SEQUENCE.lastIndex;
  }

  const tail = combined.slice(end);
  const escape = tail.lastIndexOf('\x1b');
  let nextCarry = '';
  if (escape >= 0) {
    const candidate = tail.slice(escape);
    // Keep only a possible mouse sequence prefix. Anything else is complete
    // input and must not be held back.
    if (candidate === '\x1b' || candidate === '\x1b[' || candidate.startsWith('\x1b[<')) {
      nextCarry = candidate.length <= 64 ? candidate : '';
    }
  }

  return { carry: nextCarry, directions };
}

export const MOUSE_TRACKING_ON = '\x1b[?1000h\x1b[?1006h';
export const MOUSE_TRACKING_OFF = '\x1b[?1006l\x1b[?1000l';
