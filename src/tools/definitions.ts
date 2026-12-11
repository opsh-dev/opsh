import type { LLMToolDefinition } from '../llm/types.js';

const scopeProperty = {
  type: 'string' as const,
  enum: ['local', 'remote'],
  description:
    'Execution scope. "local" means the launch workspace; typed file tools stay inside it, while run_command uses your local privileges and is not sandboxed. "remote" means hosts from the current target set.',
};

const hostsProperty = {
  type: 'array' as const,
  items: { type: 'string' as const },
  description:
    'Remote host names from the current target set. Required when scope is "remote"; omit when scope is "local".',
};

const TOOL_DEFINITIONS: LLMToolDefinition[] = [
  {
    name: 'propose_plan',
    description:
      'Propose a short numbered plan before a multi-step or multi-host task. The operator can approve, edit, or reject it before commands run. Call this before run_command when operating on more than one host or when the task needs several steps.',
    input_schema: {
      type: 'object',
      properties: {
        plan: {
          type: 'string',
          description: 'A concise numbered plan. Include which hosts groups are involved and how results will be verified.',
        },
      },
      required: ['plan'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_command',
    description:
      'Run one shell command. scope "local" runs it in the launch workspace with your local user privileges; it always asks and is not sandboxed. scope "remote" requires hosts from the current target set; commands are risk-classified and modifying or destructive commands need approval. Always set a timeout.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        command: { type: 'string', description: 'Exact shell command to run.' },
        timeout: {
          type: 'number',
          description: 'Timeout in seconds. Defaults to the configured command timeout; processes are killed on timeout.',
        },
        sudo: { type: 'boolean', description: 'POSIX remote scope only. Run through sudo; the user is prompted for a password. Windows and vendor targets reject it.' },
      },
      required: ['scope', 'command'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_files',
    description:
      'List a directory. scope "local" lists a workspace-relative directory; scope "remote" runs a read-only listing on each target host.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        path: { type: 'string', description: 'Directory path. Local paths are workspace-relative; remote paths are absolute.' },
      },
      required: ['scope'],
      additionalProperties: false,
    },
  },
  {
    name: 'glob',
    description:
      'Find files by path. scope "local" searches the workspace; scope "remote" searches target hosts over SFTP. Prefer this over listing directories when you know the file pattern. Examples: "**/*.ts", "src/**/*.tsx".',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        pattern: { type: 'string', description: 'Glob pattern matched against paths. Supports *, **, ?, {a,b}, and character classes.' },
        path: { type: 'string', description: 'Directory to search. Local paths are workspace-relative; remote paths are on the host. Defaults to the workspace or home directory.' },
        limit: { type: 'number', description: 'Maximum files to return (default 200, maximum 200).' },
      },
      required: ['scope', 'pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'grep',
    description:
      'Search file contents. scope "local" searches the workspace; scope "remote" searches target hosts over SFTP. Use this to locate code, symbols, and text before reading whole files.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        pattern: { type: 'string', description: 'Regular expression or literal text to match in file contents.' },
        path: { type: 'string', description: 'File or directory to search. Local paths are workspace-relative; remote paths are on the host. Defaults to the workspace or home directory.' },
        include: { type: 'string', description: 'Glob pattern to filter files, for example "*.ts" or "*.{ts,tsx}".' },
        literal: { type: 'boolean', description: 'Treat pattern as exact text instead of a regular expression.' },
        caseSensitive: { type: 'boolean', description: 'Use case-sensitive matching (default true).' },
        limit: { type: 'number', description: 'Maximum matching lines to return (default 200, maximum 200).' },
      },
      required: ['scope', 'pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description:
      'Read a text file with a byte limit. scope "local" reads a workspace-relative file; scope "remote" reads a path on each target host. Prefer grep and glob to find relevant files, then read targeted ranges with offset and max_bytes.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        path: { type: 'string' },
        offset: { type: 'number', description: 'Byte offset to start reading from. Use with max_bytes to read later sections of a large file.' },
        max_bytes: { type: 'number', description: 'Maximum bytes to return (capped by opsh config). The read is truncated, not rejected, when the file is larger.' },
      },
      required: ['scope', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description:
      'Write a text file. scope "local" writes inside the workspace; scope "remote" writes to target hosts. A diff is shown and the user must approve every write. Existing files keep their mode and ownership unless mode is provided. Prefer edit_file for small changes.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        path: { type: 'string' },
        content: { type: 'string' },
        mode: { type: 'number', description: 'Optional Unix mode, e.g. 420 for 0644. Omit to preserve an existing file mode.' },
      },
      required: ['scope', 'path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_file',
    description:
      'Edit a text file by replacing one exact, unique old_text block with new_text. scope "local" edits a workspace file; scope "remote" edits a target file. It shows a precise diff and preserves the existing mode.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        path: { type: 'string' },
        old_text: { type: 'string', description: 'Exact existing text to replace. It must occur exactly once in the file.' },
        new_text: { type: 'string', description: 'Replacement text. Use an empty string to delete.' },
      },
      required: ['scope', 'path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_file',
    description:
      'Delete a file or directory. scope "local" moves it to .opsh/trash inside the workspace; scope "remote" runs rm on each target host. Deletion always requires approval; set recursive true for directories.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        path: { type: 'string' },
        recursive: { type: 'boolean', description: 'Required for directories. Defaults to false.' },
      },
      required: ['scope', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_file',
    description:
      'Move or rename a file or directory. scope "local" moves it within the workspace; scope "remote" uses mv on target hosts. Moving always requires approval.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        from: { type: 'string', description: 'Existing path.' },
        to: { type: 'string', description: 'Destination path.' },
      },
      required: ['scope', 'from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'mkdir',
    description:
      'Create a directory. scope "local" creates it inside the workspace; scope "remote" uses mkdir on target hosts. Creating a directory requires approval.',
    input_schema: {
      type: 'object',
      properties: {
        scope: scopeProperty,
        hosts: hostsProperty,
        path: { type: 'string' },
        recursive: { type: 'boolean', description: 'Create missing parents when true. Defaults to true.' },
      },
      required: ['scope', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'upload_file',
    description:
      'Upload a UTF-8 file from the active local workspace to remote hosts. The operator must approve the transfer, and the remote write is atomic.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: { type: 'array', items: { type: 'string' } },
        local_path: { type: 'string', description: 'Workspace-relative local file.' },
        remote_path: { type: 'string', description: 'Absolute remote path.' },
      },
      required: ['hosts', 'local_path', 'remote_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'download_file',
    description:
      'Download a UTF-8 file from a remote host into the active local workspace. The operator must approve the transfer. Returns the local path, size, and SHA-256; use read_file with scope "local" to inspect the contents.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: { type: 'array', items: { type: 'string' } },
        remote_path: { type: 'string', description: 'Absolute remote path.' },
        local_path: { type: 'string', description: 'Workspace-relative destination.' },
      },
      required: ['hosts', 'remote_path', 'local_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_user',
    description: 'Ask the operator a question when a decision or missing information blocks safe execution.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' }, description: 'Optional suggested answers.' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'summarize',
    description:
      'Finish the task with a concise report of findings, per-host impact, failures, skipped hosts, and recommended next actions. Optional: a plain final assistant message also ends the task.',
    input_schema: {
      type: 'object',
      properties: {
        findings: { type: 'string' },
      },
      required: ['findings'],
      additionalProperties: false,
    },
  },
];

/**
 * Tools offered to the model. Read-only sessions never expose file writes or
 * plan approval: in plan mode the plan is the assistant's answer. Unified
 * operations stay available when either a workspace or a target set exists;
 * the handler rejects a scope that is unavailable.
 */
export function toolsForMode(
  readOnly: boolean,
  hasWorkspace = false,
  hasTargets = true,
): LLMToolDefinition[] {
  const mutation = new Set([
    'write_file',
    'edit_file',
    'delete_file',
    'move_file',
    'mkdir',
    'upload_file',
    'download_file',
    'propose_plan',
  ]);
  return TOOL_DEFINITIONS.filter((tool) => {
    if (
      (!hasWorkspace || !hasTargets) &&
      (tool.name === 'upload_file' || tool.name === 'download_file')
    ) {
      return false;
    }
    if (!hasWorkspace && !hasTargets) return false;
    if (readOnly && mutation.has(tool.name)) return false;
    return true;
  });
}
