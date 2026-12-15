import { describe, expect, it } from 'vitest';
import { isClickRelease, wheelRows } from '../../../../src/ui/input/mouse.js';

describe('transcript mouse helpers', () => {
  it('maps only vertical wheel directions to rows', () => {
    expect(wheelRows({ scroll: { direction: 'up' } })).toBe(-1);
    expect(wheelRows({ scroll: { direction: 'down' } })).toBe(1);
    expect(wheelRows({ scroll: { direction: 'left' } })).toBe(0);
    expect(wheelRows({})).toBe(0);
  });

  it('treats a press and release on one cell as a click', () => {
    expect(isClickRelease({ x: 4, y: 9 }, { x: 4, y: 9 }, false)).toBe(true);
  });

  it('does not treat a dragged text selection as a click', () => {
    expect(isClickRelease({ x: 4, y: 9 }, { x: 8, y: 9 }, false)).toBe(false);
    expect(isClickRelease({ x: 4, y: 9 }, { x: 4, y: 9 }, true)).toBe(false);
    expect(isClickRelease(null, { x: 4, y: 9 }, false)).toBe(false);
  });
});
