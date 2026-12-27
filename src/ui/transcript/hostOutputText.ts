import { describeProgress } from '../../util/progress.js';
import { GLYPHS } from '../design.js';
import { countLabel } from '../format.js';
import type { HostOutputItem } from './blocks.js';

interface HostOutputCache {
  stdout?: string;
  stderr?: string;
  lineCount?: number;
  stdoutDisplay?: string;
  stderrDisplay?: string;
  tail?: { earlier: number; text: string };
}

const HOST_OUTPUT_CACHE = new WeakMap<HostOutputItem, HostOutputCache>();

function cacheFor(item: HostOutputItem): HostOutputCache {
  let cache = HOST_OUTPUT_CACHE.get(item);
  if (!cache) {
    cache = {};
    HOST_OUTPUT_CACHE.set(item, cache);
  }
  return cache;
}

function normalizedStream(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
}

function stdoutText(item: HostOutputItem): string {
  const cache = cacheFor(item);
  if (cache.stdout === undefined) cache.stdout = normalizedStream(item.stdout);
  return cache.stdout;
}

function stderrText(item: HostOutputItem): string {
  const cache = cacheFor(item);
  if (cache.stderr === undefined) cache.stderr = normalizedStream(item.stderr);
  return cache.stderr;
}

function countLines(text: string): number {
  if (!text) return 0;
  // `indexOf` is native; this runs over the whole buffer for every live chunk.
  let count = 1;
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) count++;
  return count;
}

function clipFirstLines(
  text: string,
  maxLines: number,
  note: (remaining: number) => string,
): string {
  let total = 1;
  let cut = -1;
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) {
    total++;
    if (total === maxLines + 1 && cut < 0) cut = index;
  }
  if (total <= maxLines) return text;
  return `${text.slice(0, cut)}\n${note(total - maxLines)}`;
}

function lastLines(text: string, maxLines: number): { earlier: number; text: string } {
  const total = countLines(text);
  if (total <= maxLines) return { earlier: 0, text };
  let seen = 0;
  let start = 0;
  for (let index = text.length - 1; index >= 0; index--) {
    if (text.charCodeAt(index) !== 10) continue;
    seen++;
    if (seen === maxLines) {
      start = index + 1;
      break;
    }
  }
  return { earlier: total - maxLines, text: text.slice(start) };
}

/** Number of stdout and stderr lines in a host result. */
export function hostLineCount(item: HostOutputItem): number {
  const cache = cacheFor(item);
  if (cache.lineCount === undefined) {
    cache.lineCount = countLines(stdoutText(item)) + countLines(stderrText(item));
  }
  return cache.lineCount;
}

/** Short status shown in a host section header. */
export function hostStatusLabel(item: HostOutputItem): string {
  switch (item.status) {
    case 'running':
      return 'running';
    case 'ok':
      return 'ok';
    case 'failed':
      return `exit ${item.exitCode ?? '?'}`;
    case 'timeout':
      return 'timed out';
    case 'skipped':
      return 'skipped';
    case 'blocked':
      return 'blocked';
    default:
      return item.status;
  }
}

/** What a running host is doing. */
export function hostActivity(item: HostOutputItem): string {
  return item.progress ? describeProgress(item.progress.done, item.progress.total) : 'streaming';
}

export function hostStdout(item: HostOutputItem): string {
  const text = stdoutText(item);
  if (!text) return '';
  const cache = cacheFor(item);
  if (cache.stdoutDisplay === undefined) {
    cache.stdoutDisplay = clipFirstLines(
      text,
      120,
      (remaining) => `${GLYPHS.ellipsis} ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
    );
  }
  return cache.stdoutDisplay;
}

export function hostStderr(item: HostOutputItem): string {
  const text = stderrText(item);
  if (!text) return '';
  const cache = cacheFor(item);
  if (cache.stderrDisplay === undefined) {
    cache.stderrDisplay = clipFirstLines(
      text,
      60,
      (remaining) => `${GLYPHS.ellipsis} ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
    );
  }
  return cache.stderrDisplay;
}

/** Tail of a host result, keeping the newest lines when output is long. */
export function hostTailPreview(
  item: HostOutputItem,
  maxLines = 3,
): { earlier: number; text: string } {
  if (maxLines === 3) {
    const cache = cacheFor(item);
    if (cache.tail === undefined) {
      const text = [stdoutText(item), stderrText(item)].filter(Boolean).join('\n');
      cache.tail = text ? lastLines(text, 3) : { earlier: 0, text: '' };
    }
    return cache.tail;
  }
  const text = [stdoutText(item), stderrText(item)].filter(Boolean).join('\n');
  return text ? lastLines(text, maxLines) : { earlier: 0, text: '' };
}
