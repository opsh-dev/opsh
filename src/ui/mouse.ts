/**
 * Terminal-neutral mouse model used by the selection controller. OpenTUI
 * parses mouse events; `App.tsx` normalizes them to these 1-based coordinates.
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
