import { describe, expect, it } from 'vitest';
import {
  listMetrics,
  matchRanges,
  selectionWindowStart,
  wheelScrollStart,
} from '../../src/ui/listModel.js';

describe('shared list model', () => {
  const items = [
    { id: 'a', label: 'Alpha', section: 'One' },
    { id: 'b', label: 'Beta', section: 'One' },
    { id: 'c', label: 'Gamma', section: 'Two' },
    { id: 'd', label: 'Delta', section: 'Two' },
  ];

  it('reserves section headings and overflow indicators', () => {
    const metrics = listMetrics(items, 4);
    // Two section rows plus two more-indicator rows leave no item rows.
    expect(metrics.visibleRows).toBe(1);
    expect(metrics.hiddenBelow).toBe(3);
  });

  it('keeps the selected row inside a stable window', () => {
    const metrics = listMetrics(items, 6, 0);
    const start = selectionWindowStart(items, 3, metrics.visibleRows, 0);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start + metrics.visibleRows).toBeGreaterThan(3);
  });

  it('handles empty and single-item lists', () => {
    const empty = listMetrics([], 5);
    expect(empty.visibleRows).toBe(1);
    expect(empty.hiddenAbove).toBe(0);
    expect(empty.hiddenBelow).toBe(0);
    const one = listMetrics([{ id: 'a', label: 'A' }], 5);
    expect(one.start).toBe(0);
    expect(one.hiddenBelow).toBe(0);
  });

  it('does not pull the viewport back to the selected row', () => {
    const metrics = listMetrics(items, 4, 3);
    expect(metrics.start).toBe(3);
    expect(metrics.hiddenAbove).toBe(3);
  });

  it('scrolls a viewport without touching the selected row', () => {
    expect(wheelScrollStart(0, 3, 10, 4)).toBe(3);
    expect(wheelScrollStart(6, 3, 10, 4)).toBe(6);
    expect(wheelScrollStart(3, -5, 10, 4)).toBe(0);
    expect(wheelScrollStart(0, 1, 0, 4)).toBe(0);
  });

  it('finds case-insensitive match ranges', () => {
    expect(matchRanges('OpenStack', 'stack')).toEqual([{ start: 4, end: 9 }]);
    expect(matchRanges('aaaa', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(matchRanges('Alpha', '')).toEqual([]);
  });
});
