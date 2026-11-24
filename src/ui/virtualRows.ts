/** Rows assumed for a block that has never been laid out. */
const ESTIMATED_ROW_HEIGHT = 3;

export interface RowWindow {
  /** First mounted row. */
  start: number;
  /** One past the last mounted row. */
  end: number;
}

export interface RowViewport {
  /** First visible line, or `undefined` while following the newest output. */
  top: number | undefined;
  height: number;
}

/** Measured row heights, with an estimate for rows that were never laid out. */
export class RowHeights {
  private readonly heights = new Map<string, number>();

  get(key: string): number {
    return this.heights.get(key) ?? ESTIMATED_ROW_HEIGHT;
  }

  /** Returns whether the height used for this row changed. */
  set(key: string, height: number): boolean {
    const changed = this.get(key) !== height;
    this.heights.set(key, height);
    return changed;
  }

  /** Drop rows that left the transcript once they outnumber the live ones. */
  prune(rows: readonly { key: string }[]): void {
    if (this.heights.size <= rows.length * 2 + 64) return;
    const live = new Set(rows.map((row) => row.key));
    for (const key of this.heights.keys()) if (!live.has(key)) this.heights.delete(key);
  }
}

/**
 * Pick the rows to mount: the viewport plus one viewport on each side. The
 * scroll position is rounded to half a viewport so a wheel step rarely changes
 * the mounted set.
 */
export function rowWindow(
  rows: readonly { key: string }[],
  heights: RowHeights,
  viewport: RowViewport,
): RowWindow {
  const height = Math.max(1, viewport.height);
  const total = rowSpan(rows, heights, 0, rows.length);
  let from: number;
  let to: number;
  if (viewport.top === undefined) {
    from = total - 2 * height;
    to = Infinity;
  } else {
    const step = Math.max(1, Math.floor(height / 2));
    const top = Math.floor(viewport.top / step) * step;
    from = top - height;
    to = top + step + 2 * height;
  }

  // Heights that shrank since the last scroll must not leave nothing mounted.
  from = Math.min(from, total - 2 * height);

  let start = 0;
  let position = 0;
  while (start < rows.length) {
    const size = heights.get(rows[start]!.key);
    if (position + size > from) break;
    position += size;
    start++;
  }
  let end = start;
  while (end < rows.length && position < to) {
    position += heights.get(rows[end]!.key);
    end++;
  }
  return { start, end };
}

/** Height of the rows in `[start, end)`, used for the space replacing them. */
export function rowSpan(
  rows: readonly { key: string }[],
  heights: RowHeights,
  start: number,
  end: number,
): number {
  let total = 0;
  for (let index = start; index < end; index++) total += heights.get(rows[index]!.key);
  return total;
}
