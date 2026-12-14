import { GLYPHS, SPINNER_FRAMES } from '../design.js';
import { countLabel } from '../format.js';
import type { HostOutputItem, ToolGroup, ToolItem } from './blocks.js';

const TOOL_LABELS: Record<string, string> = {
  run_command: 'shell',
  read_file: 'read',
  read_output: 'output',
  write_file: 'write',
  edit_file: 'edit',
  multi_edit: 'multi-edit',
  list_files: 'list',
  delete_file: 'delete',
  move_file: 'move',
  mkdir: 'mkdir',
  grep: 'search',
  glob: 'glob',
  upload_file: 'upload',
  download_file: 'download',
  list_jobs: 'jobs',
  job_output: 'job output',
  job_stop: 'stop job',
  update_todo: 'todo',
  webfetch: 'fetch',
  propose_plan: 'plan',
  ask_user: 'ask',
  summarize: 'summary',
};

const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'multi_edit']);

/** Human-facing labels and the summary parsed out of a tool-start event. */
export function toolParts(tool: ToolItem): {
  name: string;
  label: string;
  risk?: string;
  summary: string;
  isCommand: boolean;
} {
  const match = /^(read-only|modifying|destructive):\s*([\s\S]*)$/.exec(tool.text);
  const name = tool.tool ?? 'tool';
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
    label: TOOL_LABELS[name] ?? name,
    ...(risk ? { risk } : {}),
    summary,
    isCommand: name === 'run_command',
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
  const remote = list.filter((host) => host !== 'local');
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
