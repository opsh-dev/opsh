import { stableSuggestionWindow } from './slash.js';

export interface ListModelItem {
  id: string;
  label: string;
  description?: string;
  section?: string;
}

export interface ListMetrics {
  /** Number of item rows that fit after section headings and overflow rows. */
  visibleRows: number;
  /** Maximum first visible item index. */
  maxStart: number;
  start: number;
  hiddenAbove: number;
  hiddenBelow: number;
}

/**
 * Reserve rows for section headings and the `↑/↓ more` indicators, then keep
 * the selected row inside a stable window.
 */
export function listMetrics(
  items: readonly ListModelItem[],
  index: number,
  maxRows: number,
  previousStart = 0,
): ListMetrics {
  if (items.length === 0) {
    return { visibleRows: 1, maxStart: 0, start: 0, hiddenAbove: 0, hiddenBelow: 0 };
  }
  const sectionCount = new Set(
    items.flatMap((item) => (item.section ? [item.section] : [])),
  ).size;
  const maxItemRows = Math.max(1, maxRows - sectionCount);
  const overflow = items.length > maxItemRows;
  const visibleRows = Math.max(1, maxItemRows - (overflow ? 2 : 0));
  const maxStart = Math.max(0, items.length - visibleRows);
  const window = stableSuggestionWindow(items, index, visibleRows, previousStart);
  const start = Math.min(window.start, maxStart);
  return {
    visibleRows,
    maxStart,
    start,
    hiddenAbove: start,
    hiddenBelow: Math.max(0, items.length - start - visibleRows),
  };
}

/**
 * Move a viewport start by a wheel delta without changing the selected row.
 * Shared by overlay lists and the in-prompt slash-suggestion list.
 */
export function wheelScrollStart(
  current: number,
  delta: number,
  count: number,
  visibleRows: number,
): number {
  const size = Math.max(1, Math.min(Math.max(1, visibleRows), count));
  const maxStart = Math.max(0, count - size);
  return Math.max(0, Math.min(maxStart, Math.min(current, maxStart) + delta));
}

export interface MatchRange {
  start: number;
  end: number;
}

/** Case-insensitive match ranges used to highlight a search hit in a label. */
export function matchRanges(label: string, query: string): MatchRange[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const haystack = label.toLowerCase();
  const ranges: MatchRange[] = [];
  let cursor = 0;
  while (cursor < haystack.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    ranges.push({ start: found, end: found + needle.length });
    cursor = found + needle.length;
  }
  return ranges;
}
