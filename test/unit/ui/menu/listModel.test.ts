import { describe, expect, it } from 'vitest';
import {
  clampWheelScroll,
  hasSelectionColumn,
  listColumns,
  listMetrics,
  matchRanges,
  selectionWindowStart,
  wheelScrollStart,
} from '../../../../src/ui/menu/listModel.js';

describe('shared list model', () => {
  const items = [
    { id: 'a', label: 'Alpha', section: 'One' },
    { id: 'b', label: 'Beta', section: 'One' },
    { id: 'c', label: 'Gamma', section: 'Two' },
    { id: 'd', label: 'Delta', section: 'Two' },
  ];

  it('counts only the section headings inside the window', () => {
    const metrics = listMetrics(items, 4);
    // Heading One + two rows + the lower indicator fill the viewport.
    expect(metrics.visibleRows).toBe(2);
    expect(metrics.hiddenBelow).toBe(2);
  });

  it('does not reserve every section in a large grouped list', () => {
    const providers = Array.from({ length: 30 }, (_, index) => ({
      id: `m${index}`,
      label: `Model ${index}`,
      section: `Provider ${Math.floor(index / 5)}`,
    }));
    const metrics = listMetrics(providers, 10);
    // The old global section count left only two rows; window-local headings
    // keep a useful number of models visible.
    expect(metrics.visibleRows).toBeGreaterThan(2);
    expect(metrics.hiddenBelow).toBeGreaterThan(0);
  });

  it('keeps the selected row inside a stable window', () => {
    const start = selectionWindowStart(items, 3, 6, 0);
    expect(start).toBe(0);
    const metrics = listMetrics(items, 6, start);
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
    const plain = Array.from({ length: 6 }, (_, index) => ({
      id: String(index),
      label: `Item ${index}`,
    }));
    const metrics = listMetrics(plain, 4, 3);
    expect(metrics.start).toBe(3);
    expect(metrics.hiddenAbove).toBe(3);
  });

  it('scrolls a far selection into view at the end of the list', () => {
    const plain = Array.from({ length: 20 }, (_, index) => ({
      id: String(index),
      label: `Item ${index}`,
    }));
    const start = selectionWindowStart(plain, 19, 5, 0);
    const metrics = listMetrics(plain, 5, start);
    expect(start).toBeGreaterThan(14);
    expect(start + metrics.visibleRows).toBeGreaterThan(19);
    expect(metrics.hiddenBelow).toBe(0);
  });

  it('scrolls a viewport without touching the selected row', () => {
    expect(wheelScrollStart(0, 3, 10, 4)).toBe(3);
    expect(wheelScrollStart(6, 3, 10, 4)).toBe(6);
    expect(wheelScrollStart(3, -5, 10, 4)).toBe(0);
    expect(wheelScrollStart(0, 1, 0, 4)).toBe(0);
    expect(clampWheelScroll(6, 3, 6)).toBe(6);
    expect(clampWheelScroll(0, -1, 6)).toBe(0);
  });

  it('finds case-insensitive match ranges', () => {
    expect(matchRanges('OpenStack', 'stack')).toEqual([{ start: 4, end: 9 }]);
    expect(matchRanges('aaaa', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(matchRanges('Alpha', '')).toEqual([]);
  });

  it('reserves the selection column only for lists with a current value', () => {
    expect(hasSelectionColumn([{ selected: false }, { selected: true }])).toBe(true);
    // A search that hides the current row must not shift the labels.
    expect(hasSelectionColumn([{ selected: false }])).toBe(true);
    expect(hasSelectionColumn([{}, {}])).toBe(false);
    expect(hasSelectionColumn([])).toBe(false);
  });

  it('measures the widest row with its markers and description', () => {
    expect(listColumns([{ id: 'a', label: 'Alpha' }])).toBe(9);
    expect(listColumns([{ id: 'a', label: 'Alpha', selected: true }])).toBe(11);
    expect(listColumns([{ id: 'a', label: 'Alpha', status: 'connected' }])).toBe(11);
    expect(listColumns([{ id: 'a', label: 'Alpha' }], { multiple: true })).toBe(13);
    expect(
      listColumns([
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'B', description: 'text' },
      ]),
    ).toBe(14);
  });
});
