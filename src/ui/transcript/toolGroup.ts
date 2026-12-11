import { GLYPHS, SPINNER_FRAMES } from '../design.js';
import { countLabel } from '../format.js';
import type { HostOutputItem, ToolGroup, ToolItem } from './blocks.js';

const TOOL_LABELS: Record<string, string> = {
  run_command: 'shell',
  read_file: 'read',
  write_file: 'write',
  edit_file: 'edit',
  list_files: 'list',
  delete_file: 'delete',
  move_file: 'move',
  mkdir: 'mkdir',
  grep: 'search',
  glob: 'glob',
};

const TOOL_ICONS: Record<string, string> = {
  run_command: GLYPHS.collapse,
  read_file: GLYPHS.read,
  write_file: GLYPHS.write,
  edit_file: GLYPHS.write,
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
    tool.risk ?? match?.[1] ?? (name === 'write_file' || name === 'edit_file' ? 'modifying' : undefined);
  const rawSummary = match?.[2] ?? tool.text;
  const summary =
    name === 'read_file' || name === 'write_file' || name === 'edit_file'
      ? rawSummary.replace(/^(read|write|edit)\s+/, '')
      : rawSummary;
  return {
    name,
    label: TOOL_LABELS[name] ?? name,
    icon: TOOL_ICONS[name] ?? GLYPHS.collapse,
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

/** Status glyph for a grouped tool result. */
export function groupIcon(outputs: readonly HostOutputItem[]): string {
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return GLYPHS.failed;
  }
  if (outputs.some((item) => item.status === 'running')) return SPINNER_FRAMES[0];
  if (outputs.length === 0) return '·';
  if (outputs.every((item) => item.status === 'skipped')) return GLYPHS.idle;
  return '✓';
}

/** Compact one-line description of a tool/command step. */
export function toolStepLine(group: ToolGroup): string {
  const parts = toolParts(group.tool);
  const icon = groupIcon(group.outputs);
  const totalHosts = Math.max(group.tool.hosts?.length ?? 0, group.outputs.length);
  const hosts = totalHosts > 0 ? ` · ${countLabel(totalHosts, 'host')}` : '';
  if (parts.isCommand) return `${icon} shell · $ ${parts.summary}${hosts}`;
  if (parts.name === 'write_file' || parts.name === 'edit_file') {
    return `${GLYPHS.write} Edit ${parts.summary}`;
  }
  if (parts.name === 'read_file') return `${GLYPHS.read} Read ${parts.summary}`;
  return `${icon} ${parts.label}${parts.summary ? ` · ${parts.summary}` : ''}${hosts}`;
}
