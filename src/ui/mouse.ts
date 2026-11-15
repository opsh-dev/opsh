/**
 * Ink does not expose mouse events, so opsh enables SGR mouse reporting and
 * reads button, motion, and wheel sequences from stdin. This parser is
 * chunk-safe because terminals may split an escape sequence across reads.
 */
export type MouseButton = 'left' | 'middle' | 'right' | 'none';
export type MouseAction = 'press' | 'release' | 'drag' | 'wheel';

export interface MouseEvent {
  action: MouseAction;
  button: MouseButton;
  /** 1-based terminal column. */
  x: number;
  /** 1-based terminal row. */
  y: number;
  /** -1 for wheel up, 1 for wheel down. */
  wheel?: -1 | 1;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

export interface MouseParseResult {
  /** Incomplete sequence to prepend to the next chunk. */
  carry: string;
  events: MouseEvent[];
  /** -1 for wheel up, 1 for wheel down. Kept for the scroll fast path. */
  directions: number[];
}

export interface WheelParseResult {
  carry: string;
  directions: number[];
}

const MOUSE_SEQUENCE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

function buttonName(value: number): MouseButton {
  if (value === 0) return 'left';
  if (value === 1) return 'middle';
  if (value === 2) return 'right';
  return 'none';
}

function parseMouseEvent(code: number, x: number, y: number, final: string): MouseEvent | undefined {
  const shift = (code & 4) !== 0;
  const alt = (code & 8) !== 0;
  const ctrl = (code & 16) !== 0;
  const motion = (code & 32) !== 0;
  const wheel = (code & 64) !== 0;
  const button = buttonName(code & 3);

  if (wheel) {
    // Horizontal wheel events (66/67) are not used by opsh.
    if ((code & 2) !== 0) return undefined;
    if (final !== 'M') return undefined;
    return {
      action: 'wheel',
      button: 'none',
      x,
      y,
      wheel: (code & 1) === 0 ? -1 : 1,
      shift,
      alt,
      ctrl,
    };
  }

  if (final === 'm' || (!motion && button === 'none')) {
    return { action: 'release', button, x, y, shift, alt, ctrl };
  }
  if (motion) {
    // Button 3 with motion is plain hover. Only a held button is a drag.
    if (button === 'none') return undefined;
    return { action: 'drag', button, x, y, shift, alt, ctrl };
  }
  return { action: 'press', button, x, y, shift, alt, ctrl };
}

export function parseMouseEvents(text: string, carry = ''): MouseParseResult {
  const combined = carry + text;
  const events: MouseEvent[] = [];
  const directions: number[] = [];
  let end = 0;

  MOUSE_SEQUENCE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MOUSE_SEQUENCE.exec(combined)) !== null) {
    const code = Number(match[1]);
    const event = parseMouseEvent(code, Number(match[2]), Number(match[3]), match[4]!);
    if (event) {
      events.push(event);
      if (event.action === 'wheel' && event.wheel !== undefined) directions.push(event.wheel);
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

  return { carry: nextCarry, events, directions };
}

/** Wheel-only view kept for callers that do not need buttons or motion. */
export function parseWheelEvents(text: string, carry = ''): WheelParseResult {
  const parsed = parseMouseEvents(text, carry);
  return { carry: parsed.carry, directions: parsed.directions };
}

// 1002 reports button presses, releases, and motion while a button is held,
// which is what dragging a text selection needs. 1006 switches to SGR
// coordinates so positions beyond 223 columns still work.
export const MOUSE_TRACKING_ON = '\x1b[?1002h\x1b[?1006h';
export const MOUSE_TRACKING_OFF = '\x1b[?1006l\x1b[?1002l';
