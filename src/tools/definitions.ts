import type { LLMToolDefinition } from '../llm/types.js';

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
      'Run one shell command on one or more hosts. The hosts array MUST contain only hosts from the current target set. Commands are risk-classified and modifying/destructive commands require user approval. Always set a timeout.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Host names from the current target set only.',
        },
        command: { type: 'string', description: 'Exact shell command to run.' },
        timeout: {
          type: 'number',
          description: 'Timeout in seconds. Defaults to the configured command timeout; remote processes are killed on timeout.',
        },
        sudo: { type: 'boolean', description: 'Run through sudo. The user is prompted for a password; it is never stored.' },
      },
      required: ['hosts', 'command'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description:
      'Read a remote file with a byte limit. Hosts must be in the target set. Prefer this over cat for inspecting configuration files.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: { type: 'array', items: { type: 'string' } },
        path: { type: 'string' },
        max_bytes: { type: 'number', description: 'Maximum bytes to return (capped by opsh config).' },
      },
      required: ['hosts', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description:
      'Write a remote file. A diff preview is always shown and the user must approve every write. Existing files keep their current mode and ownership unless mode is provided. Hosts must be in the target set. Prefer edit_file for small changes.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: { type: 'array', items: { type: 'string' } },
        path: { type: 'string' },
        content: { type: 'string' },
        mode: { type: 'number', description: 'Optional Unix mode, e.g. 420 for 0644. Omit to preserve an existing file mode.' },
      },
      required: ['hosts', 'path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_file',
    description:
      'Edit a remote text file by replacing one exact, unique old_text block with new_text. Prefer this over write_file for small changes: it shows a precise diff and preserves the existing file mode. Hosts must be in the target set.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: { type: 'array', items: { type: 'string' } },
        path: { type: 'string' },
        old_text: {
          type: 'string',
          description: 'Exact existing text to replace. It must occur exactly once in the file.',
        },
        new_text: { type: 'string', description: 'Replacement text. Use an empty string to delete.' },
      },
      required: ['hosts', 'path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'local_list',
    description:
      'List files and directories inside the active local workspace. Paths are relative to the workspace; this never reads outside it.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative directory; omit for the workspace root.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'local_read_file',
    description:
      'Read a UTF-8 file inside the active local workspace. Paths are relative to the workspace; sensitive files require operator approval.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        max_bytes: { type: 'number', description: 'Maximum bytes to return; capped at 1 MiB.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'local_write_file',
    description:
      'Write a file inside the active local workspace after operator approval. The write is atomic and keeps the existing mode unless mode is provided.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        content: { type: 'string' },
        mode: { type: 'number', description: 'Optional Unix mode, e.g. 493 for 0755.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'local_edit_file',
    description:
      'Replace one exact, unique text block in a file inside the active local workspace. The operator sees a diff and must approve.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_text: { type: 'string', description: 'Exact text to replace; it must occur exactly once.' },
        new_text: { type: 'string' },
      },
      required: ['path', 'old_text', 'new_text'],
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
      'Download a UTF-8 file from a remote host into the active local workspace. The operator must approve the transfer. Returns the local path, size, and SHA-256; use local_read_file to inspect the contents.',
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
      'Finish the task with a concise report of findings, per-host impact, failures, skipped hosts, and recommended next actions. Call this exactly once when the task is complete.',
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
 * plan approval: in plan mode the plan is the assistant's answer. Without a
 * selected host, remote tools are withheld and only the local workspace is
 * reachable.
 */
export function toolsForMode(
  readOnly: boolean,
  hasWorkspace = false,
  hasTargets = true,
): LLMToolDefinition[] {
  const localRead = new Set(['local_list', 'local_read_file']);
  const localWrite = new Set(['local_write_file', 'local_edit_file', 'upload_file', 'download_file']);
  const remote = new Set([
    'run_command',
    'read_file',
    'write_file',
    'edit_file',
    'upload_file',
    'download_file',
  ]);
  return TOOL_DEFINITIONS.filter((tool) => {
    if (!hasTargets && remote.has(tool.name)) return false;
    if (!hasWorkspace && (localRead.has(tool.name) || localWrite.has(tool.name))) return false;
    if (readOnly && (localWrite.has(tool.name) || tool.name === 'write_file' || tool.name === 'edit_file' || tool.name === 'propose_plan')) {
      return false;
    }
    return true;
  });
}
