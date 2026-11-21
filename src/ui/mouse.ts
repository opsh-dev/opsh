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
