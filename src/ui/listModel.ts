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
 * Reserve rows for section headings and the `↑/↓ more` indicators, then clamp
 * a requested viewport start. This does not move the viewport to follow the
 * selection; wheel scrolling and selection-following are separate operations.
 */
export function listMetrics(
  items: readonly ListModelItem[],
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
  const start = Math.min(Math.max(0, previousStart), maxStart);
  return {
    visibleRows,
    maxStart,
    start,
    hiddenAbove: start,
    hiddenBelow: Math.max(0, items.length - start - visibleRows),
  };
}

/**
 * Move a viewport only as far as needed to keep `index` visible. Call this when
 * the selection changes (keyboard or hover), not when the wheel moves the
 * viewport under a stationary pointer.
 */
export function selectionWindowStart(
  items: readonly ListModelItem[],
  index: number,
  visibleRows: number,
  previousStart = 0,
): number {
  if (items.length === 0) return 0;
  return stableSuggestionWindow(items, index, visibleRows, previousStart).start;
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
