export interface WheelEventLike {
  scroll?: { direction?: string };
}

/** Signed row step for a vertical wheel event; 0 for any other mouse event. */
export function wheelRows(event: WheelEventLike): number {
  const direction = event.scroll?.direction;
  if (direction === 'up') return -1;
  if (direction === 'down') return 1;
  return 0;
}

export interface PointerPoint {
  x: number;
  y: number;
}

/**
 * True when a left-button press and release form a click on the same cell
 * without dragging. A drag is a native text selection and must not activate
 * clickable transcript rows.
 */
export function isClickRelease(
  press: PointerPoint | null,
  release: PointerPoint,
  dragged: boolean,
): boolean {
  return press !== null && !dragged && press.x === release.x && press.y === release.y;
}
