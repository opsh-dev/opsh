import wrapAnsi from 'wrap-ansi';
import type { TranscriptItem } from './AppController.js';
import { countLabel, formatDuration, formatStatus } from './format.js';
import { parseMarkdown } from './markdown.js';

export type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;
export type HostOutputItem = Extract<TranscriptItem, { kind: 'host-output' }>;

/** A tool call and the per-host results it produced, rendered as one block. */
export interface ToolGroup {
  kind: 'tool-group';
  id: string;
  tool: ToolItem;
  outputs: HostOutputItem[];
}

export type TranscriptBlock = TranscriptItem | ToolGroup;

/**
 * Fold each tool call and the host results that follow it into a single block.
 * Host results carry the tool id; the id-less fallback keeps older transcripts
 * and synthetic results grouped correctly.
 */
export function groupTranscript(items: readonly TranscriptItem[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (item.kind !== 'tool') {
      blocks.push(item);
      continue;
    }
    const outputs: HostOutputItem[] = [];
    let cursor = index + 1;
    while (cursor < items.length) {
      const next = items[cursor]!;
      if (next.kind !== 'host-output') break;
      if (next.toolId && next.toolId !== item.id) break;
      outputs.push(next);
      cursor++;
    }
    if (outputs.length === 0 && !(item.hosts && item.hosts.length > 0)) {
      blocks.push(item);
      continue;
    }
    blocks.push({ kind: 'tool-group', id: `group-${item.id}`, tool: item, outputs });
    index = cursor - 1;
  }
  return blocks;
}

const TOOL_LABELS: Record<string, string> = {
  run_command: 'shell',
  read_file: 'read',
  write_file: 'write',
};

const TOOL_ICONS: Record<string, string> = {
  run_command: '▸',
  read_file: '→',
  write_file: '←',
};

/** Human-facing labels and the summary parsed out of a tool-start event. */
export function toolParts(tool: ToolItem): {
  name: string;
  label: string;
  icon: string;
  risk?: string;
  summary: string;
  isCommand: boolean;
} {
  const match = /^(read-only|modifying|destructive):\s*([\s\S]*)$/.exec(tool.text);
  const name = tool.tool ?? 'tool';
  const risk =
    tool.risk ?? match?.[1] ?? (name === 'write_file' ? 'modifying' : undefined);
  const rawSummary = match?.[2] ?? tool.text;
  const summary =
    name === 'read_file' || name === 'write_file'
      ? rawSummary.replace(/^(read|write)\s+/, '')
      : rawSummary;
  return {
    name,
    label: TOOL_LABELS[name] ?? name,
    icon: TOOL_ICONS[name] ?? '▸',
    ...(risk ? { risk } : {}),
    summary,
    isCommand: name === 'run_command',
  };
}

export type GroupTone = 'success' | 'error' | 'warning' | 'muted';

/** Overall status used for the block's left rail. */
export function groupTone(outputs: readonly HostOutputItem[]): GroupTone {
  if (outputs.length === 0) return 'muted';
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return 'error';
  }
  if (outputs.some((item) => item.status === 'running')) return 'warning';
  if (outputs.every((item) => item.status === 'skipped')) return 'muted';
  return 'success';
}

/**
 * Vertical space between top-level blocks. One blank line keeps major blocks
 * distinct; consecutive notices stay compact because they form a log run.
 */
export function blockGapBefore(previous: TranscriptBlock | undefined, next: TranscriptBlock): number {
  if (!previous) return 0;
  if (previous.kind === 'notice' && next.kind === 'notice') return 0;
  return 1;
}

/** Number of stdout and stderr lines in a host result. */
export function hostLineCount(item: HostOutputItem): number {
  const count = (text: string) => {
    const trimmed = text.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
    if (!trimmed) return 0;
    return trimmed.split('\n').length;
  };
  return count(item.stdout) + count(item.stderr);
}

/** Short status shown in a host section header. */
export function hostStatusLabel(item: HostOutputItem): string {
  switch (item.status) {
    case 'running':
      return 'running';
    case 'ok':
      return 'exit 0';
    case 'failed':
      return `exit ${item.exitCode ?? '?'}`;
    case 'timeout':
      return 'timed out';
    case 'skipped':
      return 'skipped';
    case 'blocked':
      return 'blocked';
    default:
      return formatStatus(item.status);
  }
}

/** Plain-text host section header, used for both rendering and height estimates. */
export function hostHeader(item: HostOutputItem): string {
  const duration = item.durationMs > 0 ? ` · ${formatDuration(item.durationMs)}` : '';
  const lines = hostLineCount(item);
  const hidden = item.collapsed
    ? ` · ${lines > 0 ? `${countLabel(lines, 'line')} hidden · ` : ''}ctrl+o`
    : '';
  return `${item.host} · ${hostStatusLabel(item)}${duration}${hidden}`;
}

export function hostStdout(item: HostOutputItem): string {
  const text = item.stdout.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
  if (!text) return '';
  return clipLines(
    text,
    120,
    (remaining) => `… ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
  );
}

export function hostStderr(item: HostOutputItem): string {
  const text = item.stderr.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
  if (!text) return '';
  return clipLines(
    text,
    60,
    (remaining) => `… ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
  );
}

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
  /** Estimated heights in terminal lines, including leading gaps and trailing pad. */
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

interface GroupHeightCacheEntry {
  width: number;
  outputs: readonly HostOutputItem[];
  height: number;
}

const groupHeightCache = new WeakMap<ToolItem, GroupHeightCacheEntry>();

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
      case 'table':
        // Approximate: top border, header, separator, body rows, bottom border.
        total += Math.max(1, line.rows.length + 4);
        break;
      default:
        total += wrappedHeight(line.text, width);
        break;
    }
  }
  return Math.max(1, total);
}

export function toolGroupHeight(group: ToolGroup, width: number): number {
  const budget = Math.max(1, Math.trunc(width));
  const cached = groupHeightCache.get(group.tool);
  if (
    cached &&
    cached.width === budget &&
    cached.outputs.length === group.outputs.length &&
    cached.outputs.every((item, index) => item === group.outputs[index])
  ) {
    return cached.height;
  }
  const inner = Math.max(1, budget - 4);
  const body = Math.max(1, budget - 6);
  const parts = toolParts(group.tool);
  const commandLine =
    group.tool.byUser === true
      ? (group.tool.userCommand ?? parts.summary)
      : parts.isCommand
        ? `$ ${parts.summary}`
        : '';
  let height = 1; // tool header
  if (commandLine) height += wrappedHeight(commandLine, inner);
  if (group.outputs.length > 0) height += 1; // separator before host sections
  group.outputs.forEach((item, index) => {
    height += wrappedHeight(hostHeader(item), inner);
    if (!item.collapsed) {
      if (item.status === 'running') height += 1;
      if (item.skippedReason) {
        height += wrappedHeight(
          `${item.status === 'blocked' ? 'reason: ' : 'skipped: '}${item.skippedReason}`,
          body,
        );
      }
      if (item.error) height += wrappedHeight(item.error, body);
      const stdout = hostStdout(item);
      const stderr = hostStderr(item);
      const hasBoth = Boolean(stdout && stderr);
      if (hasBoth) height += 1;
      if (stdout) height += wrappedHeight(stdout, body);
      if (hasBoth) height += 1;
      if (stderr) height += wrappedHeight(stderr, body);
      if (!stdout && !stderr && item.status !== 'running' && !item.skippedReason && !item.error) {
        height += 1;
      }
    }
    if (index < group.outputs.length - 1) height += 1;
  });
  groupHeightCache.set(group.tool, { width: budget, outputs: group.outputs, height });
  return height;
}

/**
 * Estimate the rendered height of one transcript block. Values are cached by
 * item identity and by the text lengths that can change while streaming.
 */
export function itemHeight(item: TranscriptBlock, width: number, showThinking: boolean): number {
  if (item.kind === 'tool-group') return toolGroupHeight(item, width);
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
      height = 1 + wrappedHeight(item.text, body);
      break;
    case 'assistant':
      height = 1 + markdownHeight(item.text, body);
      break;
    case 'thinking':
      height = showThinking
        ? 1 +
          wrappedHeight(
            clipLines(item.text, 200, (remaining) => `… ${remaining} more line(s) hidden`),
            body,
          )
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
    case 'command': {
      height = 1 + wrappedHeight(item.command, body);
      if (item.text) {
        height += 1;
        height +=
          item.format === 'markdown'
            ? markdownHeight(item.text, body)
            : wrappedHeight(item.text, body);
      }
      if (item.footer) {
        if (item.text) height += 1;
        height += wrappedHeight(item.footer, body);
      }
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
        );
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
      if (item.collapsed) break;
      if (item.status === 'running') height += 1;
      if (item.skippedReason) {
        height += wrappedHeight(
          `${item.status === 'blocked' ? 'reason: ' : 'skipped: '}${item.skippedReason}`,
          body,
        );
      }
      if (hasBoth) height += 1;
      if (stdout) height += wrappedHeight(stdout, body);
      if (hasBoth && stderr) height += 1;
      if (stderr) height += wrappedHeight(stderr, body);
      if (!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason) {
        height += 1;
      }
      break;
    }
    case 'summary':
      height = 2 + 1 + markdownHeight(item.text, Math.max(20, budget - 6));
      break;
    case 'report':
      height = 2 + 1 + wrappedHeight(item.text, Math.max(1, budget - 6));
      if (item.footer) height += wrappedHeight(item.footer, Math.max(1, budget - 6));
      break;
    case 'audit':
      height =
        2 +
        1 +
        wrappedHeight(
          clipLines(item.text, 30, (remaining) => `… ${remaining} more entries`),
          Math.max(1, budget - 6),
        );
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
  items: readonly TranscriptBlock[],
  width: number,
  viewportHeight: number,
  scrollBack: number,
  showThinking: boolean,
): TranscriptWindow {
  if (items.length === 0) {
    return { start: 0, end: 0, offset: 0, maxScrollBack: 0, atBottom: true, heights: [] };
  }

  const heights = items.map((item, index) => {
    const gap = blockGapBefore(index > 0 ? items[index - 1] : undefined, item);
    const trailing = index === items.length - 1 ? 1 : 0;
    return itemHeight(item, width, showThinking) + gap + trailing;
  });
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
