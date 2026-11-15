import wrapAnsi from 'wrap-ansi';
import type { TranscriptItem } from './AppController.js';
import { parseMarkdown } from './markdown.js';

export interface TranscriptWindow {
  /** First rendered item. */
  start: number;
  /** Exclusive end of rendered items. */
  end: number;
  /** Lines of the first rendered item that are above the viewport. */
  offset: number;
  /** Maximum scroll-back in lines for the whole transcript. */
  maxScrollBack: number;
  /** True when the requested scroll position is the live bottom. */
  atBottom: boolean;
  /** Estimated heights, in terminal lines, per item. */
  heights: number[];
}

interface HeightCacheEntry {
  width: number;
  showThinking: boolean;
  text: string;
  stdout: string;
  stderr: string;
  collapsed: boolean;
  height: number;
}

const heightCache = new WeakMap<TranscriptItem, HeightCacheEntry>();

/** Number of terminal rows a text block occupies at `width`. */
function wrappedHeight(text: string, width: number): number {
  const budget = Math.max(1, Math.trunc(width));
  let total = 0;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const wrapped = wrapAnsi(line || ' ', budget, { trim: false, hard: true });
    total += Math.max(1, wrapped.split('\n').length);
  }
  return total;
}

/** Clip a text block to `maxLines`, appending a note about the hidden remainder. */
export function clipLines(text: string, maxLines: number, note: (remaining: number) => string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n${note(lines.length - maxLines)}`;
}

/** Height of Markdown text. Each Markdown line is rendered as its own Text node. */
function markdownHeight(text: string, width: number): number {
  let total = 0;
  for (const line of parseMarkdown(text)) {
    switch (line.kind) {
      case 'blank':
      case 'rule':
        total += 1;
        break;
      case 'bullet':
        total += wrappedHeight('• '.padStart(line.indent + 2) + line.text, width);
        break;
      case 'quote':
        total += wrappedHeight(`│ ${line.text}`, width);
        break;
      case 'code':
        total += wrappedHeight(`│ ${line.text}`, width);
        break;
      default:
        total += wrappedHeight(line.text, width);
        break;
    }
  }
  return Math.max(1, total);
}

/**
 * Estimate the rendered height of one transcript item. Values are cached by
 * item identity and by the text lengths that can change while streaming.
 */
export function itemHeight(item: TranscriptItem, width: number, showThinking: boolean): number {
  const budget = Math.max(1, Math.trunc(width));
  const body = Math.max(1, budget - 4);
  const cached = heightCache.get(item);
  if (
    cached &&
    cached.width === budget &&
    cached.showThinking === showThinking &&
    cached.text === ((item as { text?: string }).text ?? '') &&
    cached.stdout === ((item as { stdout?: string }).stdout ?? '') &&
    cached.stderr === ((item as { stderr?: string }).stderr ?? '') &&
    cached.collapsed === ((item as { collapsed?: boolean }).collapsed ?? false)
  ) {
    return cached.height;
  }

  let height = 1;
  switch (item.kind) {
    case 'user':
      height = 1 + wrappedHeight(item.text, body) + 1;
      break;
    case 'assistant':
      height = 1 + markdownHeight(item.text, body) + 1;
      break;
    case 'thinking':
      height = showThinking
        ? 1 +
          wrappedHeight(
            clipLines(item.text, 200, (remaining) => `… ${remaining} more line(s) hidden`),
            body,
          ) +
          1
        : item.streaming
          ? 1
          : 0;
      break;
    case 'notice': {
      const lines = item.text.replace(/\r\n/g, '\n').split('\n');
      height =
        wrappedHeight(lines[0] ?? '', Math.max(1, budget - 2)) +
        lines.slice(1).reduce((sum, line) => sum + wrappedHeight(line, body), 0);
      break;
    }
    case 'tool':
      height = Math.max(1, wrappedHeight(item.text, Math.max(1, budget - 2)));
      break;
    case 'plan':
      height =
        2 +
        1 +
        markdownHeight(
          clipLines(item.text, 40, (remaining) => `… ${remaining} more line(s) hidden`),
          Math.max(20, budget - 8),
        ) +
        2;
      break;
    case 'host-output': {
      const stdout = item.stdout
        ? clipLines(item.stdout, 120, (remaining) => `… ${remaining} more line(s)`)
        : '';
      const stderr = item.stderr
        ? clipLines(item.stderr, 60, (remaining) => `… ${remaining} more line(s)`)
        : '';
      const hasBoth = Boolean(item.stdout && item.stderr);
      height = 1; // header
      height += Math.max(1, wrappedHeight(`$ ${item.command}`, body));
      if (item.collapsed) {
        height += 1; // margin
        break;
      }
      if (item.status === 'running') height += 1;
      if (item.skippedReason) height += wrappedHeight(`skipped: ${item.skippedReason}`, body);
      if (hasBoth) height += 1;
      if (stdout) height += wrappedHeight(stdout, body);
      if (hasBoth && stderr) height += 1;
      if (stderr) height += wrappedHeight(stderr, body);
      if (!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason) {
        height += 1;
      }
      height += 1; // margin
      break;
    }
    case 'summary':
      height = 2 + 1 + markdownHeight(item.text, Math.max(20, budget - 6)) + 2;
      break;
    case 'report':
      height = 2 + 1 + wrappedHeight(item.text, Math.max(1, budget - 6));
      if (item.footer) height += wrappedHeight(item.footer, Math.max(1, budget - 6));
      height += 1;
      break;
    case 'audit':
      height =
        2 +
        1 +
        wrappedHeight(
          clipLines(item.text, 30, (remaining) => `… ${remaining} more entries`),
          Math.max(1, budget - 6),
        ) +
        2;
      break;
    default:
      height = 1;
      break;
  }

  height = Math.max(0, height);
  heightCache.set(item, {
    width: budget,
    showThinking,
    text: (item as { text?: string }).text ?? '',
    stdout: (item as { stdout?: string }).stdout ?? '',
    stderr: (item as { stderr?: string }).stderr ?? '',
    collapsed: (item as { collapsed?: boolean }).collapsed ?? false,
    height,
  });
  return height;
}

/**
 * Pick the slice of transcript items that overlaps the viewport, plus one item
 * of overscan on each side. `scrollBack` is measured in lines from the bottom.
 */
export function transcriptWindow(
  items: readonly TranscriptItem[],
  width: number,
  viewportHeight: number,
  scrollBack: number,
  showThinking: boolean,
): TranscriptWindow {
  if (items.length === 0) {
    return { start: 0, end: 0, offset: 0, maxScrollBack: 0, atBottom: true, heights: [] };
  }

  const heights = items.map((item) => itemHeight(item, width, showThinking));
  const total = heights.reduce((sum, height) => sum + height, 0);
  const maxScrollBack = Math.max(0, total - viewportHeight);
  const clamped = Math.max(0, Math.min(maxScrollBack, Math.trunc(scrollBack)));
  const top = maxScrollBack - clamped;

  let prefix = 0;
  let index = 0;
  while (index < items.length - 1 && prefix + heights[index]! <= top) {
    prefix += heights[index]!;
    index++;
  }

  // Start at the intersecting item, then walk backwards until the rendered
  // slice covers the viewport. This protects against over-estimated heights
  // leaving a blank strip at the bottom.
  let start = index;
  let covered = 0;
  for (let probe = index; probe < items.length && covered < viewportHeight; probe++) {
    covered += heights[probe]!;
  }
  while (start > 0 && covered < viewportHeight) {
    start--;
    covered += heights[start]!;
  }
  if (start > 0) start--; // one item of overscan above

  let prefixStart = prefix;
  for (let probe = start; probe < index; probe++) prefixStart -= heights[probe]!;
  const offset = top - prefixStart;
  const within = top - prefix;

  let end = index;
  let used = -within;
  while (end < items.length && used < viewportHeight) {
    used += heights[end]!;
    end++;
  }
  end = Math.min(items.length, end + 1);

  return {
    start,
    end,
    offset: Math.max(0, offset),
    maxScrollBack,
    atBottom: clamped === 0,
    heights,
  };
}
