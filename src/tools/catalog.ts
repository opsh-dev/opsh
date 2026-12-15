/**
 * Display labels and transcript count buckets for every model-facing tool.
 *
 * This is deliberately separate from `registry.ts`: the TUI can read tool
 * presentation metadata without loading the executor, while `defineTool`
 * refuses to register a tool that has no entry here.
 */

export type ToolCountKey = 'commands' | 'edits' | 'reads' | 'searches' | 'other';

export interface ToolCatalogEntry {
  /** Friendly label shown in the transcript, for example `read` or `shell`. */
  label: string;
  /** Bucket used by the collapsed turn summary. Every tool has one. */
  count: ToolCountKey;
}

const TOOL_CATALOG = new Map<string, ToolCatalogEntry>([
  ['propose_plan', { label: 'plan', count: 'other' }],
  ['run_command', { label: 'shell', count: 'commands' }],
  ['list_files', { label: 'list', count: 'reads' }],
  ['glob', { label: 'glob', count: 'searches' }],
  ['grep', { label: 'search', count: 'searches' }],
  ['read_file', { label: 'read', count: 'reads' }],
  ['read_output', { label: 'output', count: 'reads' }],
  ['webfetch', { label: 'fetch', count: 'other' }],
  ['list_jobs', { label: 'jobs', count: 'other' }],
  ['job_output', { label: 'job output', count: 'other' }],
  ['job_stop', { label: 'stop job', count: 'other' }],
  ['job_wait', { label: 'wait job', count: 'other' }],
  ['write_file', { label: 'write', count: 'edits' }],
  ['edit_file', { label: 'edit', count: 'edits' }],
  ['multi_edit', { label: 'multi-edit', count: 'edits' }],
  ['delete_file', { label: 'delete', count: 'edits' }],
  ['move_file', { label: 'move', count: 'edits' }],
  ['mkdir', { label: 'mkdir', count: 'edits' }],
  ['upload_file', { label: 'upload', count: 'other' }],
  ['download_file', { label: 'download', count: 'other' }],
  ['ask_user', { label: 'ask', count: 'other' }],
  ['update_todo', { label: 'todo', count: 'other' }],
  ['summarize', { label: 'summary', count: 'other' }],
]);

export function toolCatalogEntry(name: string): ToolCatalogEntry | undefined {
  return TOOL_CATALOG.get(name);
}

export function toolCatalogNames(): readonly string[] {
  return [...TOOL_CATALOG.keys()];
}

/** Friendly label; unknown names stay readable instead of disappearing. */
export function toolLabel(name: string): string {
  return TOOL_CATALOG.get(name)?.label ?? name;
}

/** Count bucket; unknown names fall into the generic `tool` bucket. */
export function toolCountKey(name: string): ToolCountKey {
  return TOOL_CATALOG.get(name)?.count ?? 'other';
}
