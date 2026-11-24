import { describe, expect, it } from 'vitest';
import { RowHeights, rowSpan, rowWindow } from '../../../../src/ui/transcript/virtualRows.js';

const rows = Array.from({ length: 100 }, (_, index) => ({ key: `r${index}` }));

function measured(height: number): RowHeights {
  const heights = new RowHeights();
  for (const row of rows) heights.set(row.key, height);
  return heights;
}

describe('row windowing', () => {
  it('mounts only the tail while following', () => {
    expect(rowWindow(rows, measured(2), { top: undefined, height: 20 })).toEqual({ start: 80, end: 100 });
  });

  it('mounts one viewport on each side of a scrolled position', () => {
    const { start, end } = rowWindow(rows, measured(2), { top: 100, height: 20 });
    expect(start * 2).toBeLessThanOrEqual(80);
    expect(end * 2).toBeGreaterThanOrEqual(140);
    expect(end - start).toBeLessThan(45);
  });

  it('always covers the viewport, whatever the scroll position', () => {
    const heights = measured(3);
    for (let top = 0; top <= 280; top++) {
      const { start, end } = rowWindow(rows, heights, { top, height: 20 });
      expect(rowSpan(rows, heights, 0, start)).toBeLessThanOrEqual(top);
      expect(rowSpan(rows, heights, 0, end)).toBeGreaterThanOrEqual(top + 20);
    }
  });

  it('keeps the window stable across small scroll steps', () => {
    const heights = measured(2);
    expect(rowWindow(rows, heights, { top: 101, height: 20 })).toEqual(
      rowWindow(rows, heights, { top: 109, height: 20 }),
    );
  });

  it('falls back to the tail when the position is past the end', () => {
    expect(rowWindow(rows, measured(1), { top: 5_000, height: 20 })).toEqual({ start: 60, end: 100 });
  });

  it('handles an empty transcript', () => {
    expect(rowWindow([], new RowHeights(), { top: undefined, height: 20 })).toEqual({ start: 0, end: 0 });
  });

  it('preserves the total height around the window', () => {
    const heights = measured(2);
    const { start, end } = rowWindow(rows, heights, { top: 100, height: 20 });
    expect(
      rowSpan(rows, heights, 0, start) + rowSpan(rows, heights, start, end) + rowSpan(rows, heights, end, 100),
    ).toBe(200);
  });
});

describe('row heights', () => {
  it('reports only heights that change the layout', () => {
    const heights = new RowHeights();
    const estimate = heights.get('a');
    expect(heights.set('a', estimate)).toBe(false);
    expect(heights.set('a', estimate + 1)).toBe(true);
    expect(heights.set('a', estimate + 1)).toBe(false);
  });

  it('forgets rows that left the transcript', () => {
    const heights = measured(9);
    heights.prune([{ key: 'r0' }]);
    expect(heights.get('r0')).toBe(9);
    expect(heights.get('r1')).not.toBe(9);
  });
});
