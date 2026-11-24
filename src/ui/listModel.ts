export interface ListModelItem {
  id: string;
  label: string;
  description?: string;
  section?: string;
}

/**
 * Single-select lists reserve a marker column left of the labels. Rows that
 * define `selected`, even as false, keep the column while a search hides the
 * current row, so labels do not shift as the operator types.
 */
export function hasSelectionColumn(
  items: readonly { selected?: boolean }[],
): boolean {
  return items.some((item) => item.selected !== undefined);
}

/** Columns in front of a label: padding, cursor, marker, and status glyph. */
export function listPrefixColumns(
  items: readonly { selected?: boolean; status?: unknown }[],
  multiple = false,
): number {
  return (
    1 +
    2 +
    (multiple ? 4 : hasSelectionColumn(items) ? 2 : 0) +
    (hasStatusColumn(items) ? 2 : 0)
  );
}

/** Host lists reserve a status column so labels align with non-host rows. */
export function hasStatusColumn(items: readonly { status?: unknown }[]): boolean {
  return items.some((item) => item.status !== undefined);
}

/** Label column width; long labels overflow it rather than widening every row. */
export function listLabelColumns(items: readonly ListModelItem[]): number {
  return Math.min(28, Math.max(0, ...items.map((item) => item.label.length)));
}

/** Columns the widest row or section heading needs, including row padding. */
export function listColumns(
  items: readonly (ListModelItem & { selected?: boolean; status?: unknown })[],
  options: { multiple?: boolean; metaColumns?: number } = {},
): number {
  const prefix = listPrefixColumns(items, options.multiple);
  const padded = listLabelColumns(items);
  const meta = options.metaColumns ? options.metaColumns + 1 : 0;
  return items.reduce((widest, item) => {
    const trailing = meta + (item.description ? item.description.length + 1 : 0);
    const label = trailing > 0 ? Math.max(padded, item.label.length) : item.label.length;
    return Math.max(widest, prefix + label + trailing + 1, item.section?.length ?? 0);
  }, 0);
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

function sectionHeadingRows(items: readonly ListModelItem[], index: number): number {
  const section = items[index]?.section;
  if (!section) return 0;
  return index === 0 || items[index - 1]?.section !== section ? 1 : 0;
}

function fitItemWindow(
  items: readonly ListModelItem[],
  start: number,
  budget: number,
): { count: number; rows: number } {
  let rows = 0;
  let count = 0;
  for (let index = start; index < items.length; index += 1) {
    const cost = 1 + sectionHeadingRows(items, index);
    if (rows + cost > budget) break;
    rows += cost;
    count += 1;
  }
  return { count, rows };
}

/** Lowest start that still shows the final item with the fullest window. */
function bottomStart(items: readonly ListModelItem[], maxRows: number): number {
  for (let candidate = 0; candidate < items.length; candidate += 1) {
    const budget = Math.max(1, maxRows - (candidate > 0 ? 1 : 0));
    if (fitItemWindow(items, candidate, budget).count === items.length - candidate) {
      return candidate;
    }
  }
  return Math.max(0, items.length - 1);
}

/**
 * Count section headings and overflow rows only when they occur in the current
 * window, then clamp a requested viewport start. This does not move the
 * viewport to follow the selection; wheel scrolling and selection-following are
 * separate operations.
 */
export function listMetrics(
  items: readonly ListModelItem[],
  maxRows: number,
  previousStart = 0,
): ListMetrics {
  if (items.length === 0) {
    return { visibleRows: 1, maxStart: 0, start: 0, hiddenAbove: 0, hiddenBelow: 0 };
  }
  const maxStart = bottomStart(items, maxRows);
  const start = Math.min(Math.max(0, previousStart), maxStart);
  const aboveRows = start > 0 ? 1 : 0;
  let budget = Math.max(1, maxRows - aboveRows);
  let fit = fitItemWindow(items, start, budget);
  let hiddenBelow = Math.max(0, items.length - start - fit.count);
  if (hiddenBelow > 0) {
    // The lower indicator is only needed when rows remain below the window.
    budget = Math.max(1, budget - 1);
    fit = fitItemWindow(items, start, budget);
    hiddenBelow = Math.max(0, items.length - start - fit.count);
  }
  return {
    visibleRows: Math.max(1, fit.count),
    maxStart,
    start,
    hiddenAbove: start,
    hiddenBelow,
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
  maxRows: number,
  previousStart = 0,
): number {
  if (items.length === 0) return 0;
  const target = Math.max(0, Math.min(index, items.length - 1));
  const maxStart = bottomStart(items, maxRows);
  let start = Math.min(Math.max(0, previousStart), maxStart);
  if (target < start) start = target;
  // Jump close to the target, then advance until the row is actually visible.
  start = Math.max(start, target - Math.max(1, maxRows));
  let metrics = listMetrics(items, maxRows, start);
  while (
    target >= start + metrics.visibleRows &&
    start < target &&
    start < maxStart
  ) {
    start += 1;
    metrics = listMetrics(items, maxRows, start);
  }
  return Math.min(start, maxStart);
}

/** Clamp a wheel move to an already-computed first visible item. */
export function clampWheelScroll(
  current: number,
  delta: number,
  maxStart: number,
): number {
  const limit = Math.max(0, maxStart);
  return Math.max(0, Math.min(limit, Math.min(current, limit) + delta));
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
  return clampWheelScroll(current, delta, Math.max(0, count - size));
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
