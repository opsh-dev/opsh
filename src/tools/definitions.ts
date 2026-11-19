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
      'Write a remote file. A diff preview is always shown and the user must approve every write. Hosts must be in the target set. Prefer minimal changes.',
    input_schema: {
      type: 'object',
      properties: {
        hosts: { type: 'array', items: { type: 'string' } },
        path: { type: 'string' },
        content: { type: 'string' },
        mode: { type: 'number', description: 'Unix mode, e.g. 420 for 0644.' },
      },
      required: ['hosts', 'path', 'content'],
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
 * plan approval: in plan mode the plan is the assistant's answer.
 */
export function toolsForMode(readOnly: boolean): LLMToolDefinition[] {
  return readOnly
    ? TOOL_DEFINITIONS.filter((tool) => tool.name !== 'write_file' && tool.name !== 'propose_plan')
    : TOOL_DEFINITIONS;
}
