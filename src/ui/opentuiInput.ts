import type { MouseButton, MouseEvent } from './mouse.js';

/** The subset of OpenTUI's MouseEvent that opsh reads. */
export interface OpenTuiMouseLike {
  type: string;
  button: number;
  x: number;
  y: number;
  modifiers: { shift: boolean; alt: boolean; ctrl: boolean };
  scroll?: { direction: string; delta: number };
}

function mouseButton(button: number): MouseButton {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return 'none';
}

/** Translate an OpenTUI global 0-based mouse event into opsh's 1-based model. */
export function toOpshMouse(event: OpenTuiMouseLike): MouseEvent | undefined {
  const base = {
    button: mouseButton(event.button),
    x: event.x + 1,
    y: event.y + 1,
    shift: event.modifiers.shift,
    alt: event.modifiers.alt,
    ctrl: event.modifiers.ctrl,
  };
  if (event.type === 'down') return { action: 'press', ...base };
  if (event.type === 'up') return { action: 'release', ...base };
  if (event.type === 'drag') return { action: 'drag', ...base };
  if (event.type === 'scroll') {
    const wheel: -1 | 1 = event.scroll?.direction === 'up' ? -1 : 1;
    return {
      action: 'wheel',
      button: 'none',
      x: base.x,
      y: base.y,
      wheel,
      shift: base.shift,
      alt: base.alt,
      ctrl: base.ctrl,
    };
  }
  return undefined;
}
