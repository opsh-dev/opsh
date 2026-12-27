import { describeProgress } from '../../util/progress.js';
import { toolLabel } from '../../tools/registry.js';
import { GLYPHS, SPINNER_FRAMES } from '../design.js';
import { countLabel } from '../format.js';
import type { HostOutputItem, ToolGroup, ToolItem } from './blocks.js';

const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'multi_edit']);

/** Human-facing labels and the summary parsed out of a tool-start event. */
export function toolParts(tool: ToolItem): {
  name: string;
  label: string;
  risk?: string;
  summary: string;
  isCommand: boolean;
} {
  const name = tool.tool ?? 'tool';
  const label = toolLabel(name);
  const isCommand = name === 'run_command';
  if (tool.detail !== undefined) {
    return {
      name,
      label,
      ...(tool.risk ? { risk: tool.risk } : {}),
      summary: tool.detail,
      isCommand,
    };
  }
  // Legacy transcripts stored only the rendered summary string.
  const match = /^(read-only|modifying|destructive):\s*([\s\S]*)$/.exec(tool.text);
  const risk =
    tool.risk ??
    match?.[1] ??
    (name === 'write_file' || name === 'edit_file' || name === 'multi_edit'
      ? 'modifying'
      : undefined);
  const rawSummary = match?.[2] ?? tool.text;
  const summary = PATH_TOOLS.has(name)
    ? rawSummary.replace(/^(read|write|edit|multi-edit)\s+/, '')
    : rawSummary;
  return {
    name,
    label,
    ...(risk ? { risk } : {}),
    summary,
    isCommand,
  };
}

/** One consistent host suffix for local and remote tool headers. */
export function toolHostSuffix(
  tool: ToolItem,
  outputs: readonly HostOutputItem[],
): string {
  const hosts = new Set<string>();
  for (const host of tool.hosts ?? []) hosts.add(host);
  for (const output of outputs) hosts.add(output.host);
  const list = [...hosts];
  if (list.length === 0) return '';
  if (list.length === 1 && list[0] === 'local') return ' · local';
  if (list.length === 1 && list[0]!.startsWith('mcp:')) return ` · ${list[0]!.slice('mcp:'.length)}`;
  const remote = list.filter((host) => host !== 'local' && !host.startsWith('mcp:'));
  if (remote.length === 0) return ' · local';
  const prefix = list.includes('local') ? 'local + ' : '';
  return ` · ${prefix}${countLabel(remote.length, 'host')}`;
}

export type GroupTone = 'success' | 'error' | 'warning' | 'muted';

/** Overall status used for the block's left rail. */
export function groupTone(outputs: readonly HostOutputItem[], ok?: boolean): GroupTone {
  if (outputs.length === 0) return ok === undefined ? 'muted' : ok ? 'success' : 'error';
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return 'error';
  }
  if (outputs.some((item) => item.status === 'running')) return 'warning';
  if (outputs.every((item) => item.status === 'skipped')) return 'muted';
  return 'success';
}

/** Status glyph for a grouped tool result. */
export function groupIcon(outputs: readonly HostOutputItem[], ok?: boolean): string {
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return GLYPHS.failed;
  }
  if (outputs.some((item) => item.status === 'running')) return SPINNER_FRAMES[0];
  if (outputs.length === 0) return ok === undefined ? '·' : ok ? '✓' : GLYPHS.failed;
  if (outputs.every((item) => item.status === 'skipped')) return GLYPHS.idle;
  return '✓';
}

/** Compact one-line description of a tool/command step. */
export function toolStepLine(group: ToolGroup): string {
  const parts = toolParts(group.tool);
  const icon = groupIcon(group.outputs, group.tool.ok);
  const suffix = toolHostSuffix(group.tool, group.outputs);
  if (parts.isCommand) return `${icon} shell · $ ${parts.summary}${suffix}`;
  return `${icon} ${parts.label}${parts.summary ? ` · ${parts.summary}` : ''}${suffix}`;
}

/** Progress of the transfers still running, as one total over their hosts. */
export function transferProgress(
  outputs: readonly HostOutputItem[],
): { done: number; total: number } | undefined {
  const running = outputs.flatMap((item) => (item.status === 'running' && item.progress ? [item.progress] : []));
  if (running.length === 0) return undefined;
  const sum = (key: 'done' | 'total'): number => running.reduce((total, item) => total + item[key], 0);
  return { done: sum('done'), total: sum('total') };
}

/** Concise reason shown inline when a collapsed tool result needs attention, or the progress of a transfer. */
export function toolNote(group: ToolGroup): string | undefined {
  for (const output of group.outputs) {
    if (output.error) return output.error;
    if (!output.skippedReason) continue;
    if (output.status === 'blocked') return `reason: ${output.skippedReason}`;
    if (output.status === 'skipped') return `skipped: ${output.skippedReason}`;
    return output.skippedReason;
  }
  const progress = transferProgress(group.outputs);
  return progress && describeProgress(progress.done, progress.total);
}
