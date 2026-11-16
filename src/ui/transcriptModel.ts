import type { TranscriptItem } from './types.js';
import { countLabel } from './format.js';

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
      return item.status;
  }
}

function clipLines(text: string, maxLines: number, note: (remaining: number) => string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n${note(lines.length - maxLines)}`;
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
