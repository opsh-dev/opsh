import { z } from 'zod';
import type { LLMToolDefinition } from '../llm/types.js';
import type { ToolExecutor } from './executor.js';
import type { ToolContext, ToolResult } from './executor/types.js';

/** Where a tool may run. Unified tools accept either scope and reject the wrong one in their handler. */
type ToolRequires = 'any' | 'both';

/** The result of validating one model tool call. */
export type ToolParseResult =
  | { ok: true; input: Record<string, unknown> }
  | { ok: false; message: string };

export type ToolRisk = 'read-only' | 'modifying' | 'destructive';

/** Transcript bucket used by the collapsed turn summary. */
export type ToolCountKey = 'commands' | 'edits' | 'reads' | 'searches' | 'other';

/** How the transcript presents a tool and one call to it. */
interface ToolPresentation {
  /** Friendly label, for example `read` or `shell`. */
  label: string;
  count: ToolCountKey;
  /** Describe one call before its handler runs. Input is not validated yet. */
  start(
    input: Record<string, unknown>,
    name: string,
    commandRisk?: ToolRisk,
  ): { risk?: ToolRisk; detail: string; verb?: string };
}

export interface ToolSpec extends ToolPresentation {
  name: string;
  description: string;
  /** Model-facing definition generated from `input`. */
  definition: LLMToolDefinition;
  availableInPlan: boolean;
  /** Refuse execution in plan mode even if a caller bypasses the tool list. */
  blockedInPlan: boolean;
  /** Safe to run beside other read-only tools in one model round. */
  parallelSafe: boolean;
  requires: ToolRequires;
  /** Validate one model call. An omitted `scope` is accepted for older callers and inferred by the handler. */
  parse(value: unknown): ToolParseResult;
  handler(
    executor: ToolExecutor,
    input: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult> | ToolResult;
}

interface ToolConfig<Input extends Record<string, unknown>> extends ToolPresentation {
  name: string;
  description: string;
  input: z.ZodType<Input>;
  availableInPlan: boolean;
  blockedInPlan: boolean;
  parallelSafe: boolean;
  requires?: ToolRequires;
  handler: (executor: ToolExecutor, input: Input, context: ToolContext) => Promise<ToolResult> | ToolResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface IssueLike {
  path: PropertyKey[];
  message: string;
}

/** Compact, actionable feedback for a model that sent invalid arguments. */
export function invalidArgumentsMessage(tool: string, issues: readonly IssueLike[], value: unknown): string {
  const details = issues.slice(0, 5).map((issue) => {
    const at = issue.path.length > 0 ? issue.path.map(String).join('.') : 'root';
    return `- ${at}: ${issue.message}`;
  });
  if (issues.length > 5) details.push(`- ...and ${issues.length - 5} more`);
  const rendered = JSON.stringify(value, null, 2) ?? String(value);
  const provided = rendered.length > 4_000 ? `${rendered.slice(0, 4_000)}\n…` : rendered;
  return [
    `Invalid arguments for tool "${tool}":`,
    details.join('\n'),
    '',
    'Arguments provided:',
    provided,
    '',
    'Update the arguments and call the tool again.',
  ].join('\n');
}

/**
 * Build the model-facing JSON Schema. Runtime validation accepts an omitted
 * `scope` with `hosts` for compatibility, but the model is still told to choose
 * one explicitly.
 */
function modelDefinition(
  name: string,
  description: string,
  input: z.ZodType,
): LLMToolDefinition {
  const raw = z.toJSONSchema(input) as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  const properties = raw.properties ?? {};
  const required = new Set(raw.required ?? []);
  if (Object.hasOwn(properties, 'scope')) required.add('scope');
  return {
    name,
    description,
    input_schema: {
      type: 'object',
      properties,
      ...(required.size > 0 ? { required: [...required] } : {}),
      additionalProperties: false,
    },
  };
}

function defineTool<Input extends Record<string, unknown>>(config: ToolConfig<Input>): ToolSpec {
  return {
    name: config.name,
    label: config.label,
    count: config.count,
    start: config.start,
    description: config.description,
    definition: modelDefinition(config.name, config.description, config.input),
    availableInPlan: config.availableInPlan,
    blockedInPlan: config.blockedInPlan,
    parallelSafe: config.parallelSafe,
    requires: config.requires ?? 'any',
    parse(value) {
      if (!isRecord(value)) {
        return {
          ok: false,
          message: invalidArgumentsMessage(config.name, [{ path: [], message: 'must be an object' }], value),
        };
      }
      const parsed = config.input.safeParse(value);
      if (!parsed.success) {
        return { ok: false, message: invalidArgumentsMessage(config.name, parsed.error.issues, value) };
      }
      return { ok: true, input: parsed.data as Record<string, unknown> };
    },
    handler: (executor, input, context) => config.handler(executor, input as Input, context),
  };
}

const scope = z
  .enum(['local', 'remote'])
  .optional()
  .describe(
    'Execution scope. "local" means the launch workspace; typed file tools stay inside it, while run_command uses your local privileges and is not sandboxed. "remote" means hosts from the current target set.',
  );

const hosts = z
  .array(z.string())
  .optional()
  .describe(
    'Remote host names from the current target set. Required when scope is "remote"; omit when scope is "local".',
  );

function text(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === 'string' ? value.trim() : '';
}

function searchDetail(input: Record<string, unknown>, name: string): string {
  const path = text(input, 'path');
  return `${text(input, 'pattern') || name}${path ? ` in ${path}` : ''}`;
}

const fileSudo = z
  .boolean()
  .optional()
  .describe(
    'POSIX remote scope only. Read and replace the remote file as root, for files the login user cannot change, such as most of /etc. Requires an absolute path.',
  );

/**
 * Every model-facing tool: schema, policy metadata, presentation, and handler.
 * The executor is imported as a type only, so the TUI can read the metadata
 * without loading the handlers.
 */
const TOOLS: ToolSpec[] = [
  defineTool({
    name: 'propose_plan',
    label: 'plan',
    count: 'other',
    start: () => ({ detail: '' }),
    description:
      'Propose a short numbered plan for the operator to approve, edit, or reject. Optional: use it when the operator asks for a plan or when several dependent changes are worth reviewing together, not for lookups or single commands. List the changing commands in commands: the operator then approves them once here, and each runs once per host without another dialog. Destructive commands, sensitive reads, and file changes still ask.',
    input: z
      .object({
        plan: z
          .string()
          .min(1)
          .describe(
            'A concise numbered plan. Include which hosts groups are involved and how results will be verified.',
          ),
        commands: z
          .array(
            z
              .object({
                command: z.string().min(1).describe('Exact shell command, as it will be sent to run_command.'),
                hosts: z.array(z.string()).min(1).describe('Host names from the current target set.'),
                sudo: z.boolean().optional().describe('Set when run_command will be called with sudo.'),
              })
              .strict(),
          )
          .max(30)
          .optional()
          .describe(
            'The remote commands the plan will run, in order. Only list a command whose exact text is already known; a different command, host, or sudo value asks again.',
          ),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: false,
    parallelSafe: false,
    handler: (executor, input, context) => executor.proposePlan(input, context),
  }),
  defineTool({
    name: 'run_command',
    label: 'shell',
    count: 'commands',
    start: (input, name, risk = 'modifying') => ({ risk, detail: text(input, 'command') || name }),
    description:
      'Run one shell command. scope "local" runs it in the launch workspace with your local user privileges; it asks unless it is a plain read of workspace files, and is not sandboxed. scope "remote" requires hosts from the current target set; commands are risk-classified and modifying or destructive commands need approval. Set background true for a long-running remote command; use job_wait to block for its result, or list_jobs/job_output/job_stop to inspect or stop it. Always set a timeout.',
    input: z
      .object({
        scope,
        hosts,
        command: z.string().min(1).describe('Exact shell command to run.'),
        timeout: z
          .number()
          .min(1)
          .optional()
          .describe('Timeout in seconds. Defaults to the configured command timeout; processes are killed on timeout.'),
        sudo: z
          .boolean()
          .optional()
          .describe(
            'POSIX remote scope only. Run through sudo; the user is asked for a password only when the host needs one. Windows and vendor targets reject it.',
          ),
        background: z
          .boolean()
          .optional()
          .describe(
            'Remote scope only. Start the command, return its run id immediately, and keep it running after this tool call. Use job_wait to wait for completion, or job_output to read retained output.',
          ),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: false,
    handler: (executor, input, context) => executor.runCommand(input, context),
  }),
  defineTool({
    name: 'list_files',
    label: 'list',
    count: 'reads',
    start: (input) => ({ risk: 'read-only', detail: text(input, 'path') || '.' }),
    description:
      'List a directory. scope "local" lists a workspace-relative directory; scope "remote" runs a read-only listing on each target host.',
    input: z
      .object({
        scope,
        hosts,
        path: z
          .string()
          .optional()
          .describe('Directory path. Local paths are workspace-relative; remote paths are absolute.'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.listFiles(input, context),
  }),
  defineTool({
    name: 'glob',
    label: 'glob',
    count: 'searches',
    start: (input, name) => ({ risk: 'read-only', detail: searchDetail(input, name) }),
    description:
      'Find files by path. scope "local" searches the workspace; scope "remote" searches target hosts over SFTP. Prefer this over listing directories when you know the file pattern. Examples: "**/*.ts", "src/**/*.tsx".',
    input: z
      .object({
        scope,
        hosts,
        pattern: z
          .string()
          .min(1)
          .describe('Glob pattern matched against paths. Supports *, **, ?, {a,b}, and character classes.'),
        path: z
          .string()
          .optional()
          .describe(
            'Directory to search. Local paths are workspace-relative; remote paths are on the host. Defaults to the workspace or home directory.',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Maximum files to return (default 200, maximum 200).'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.glob(input, context),
  }),
  defineTool({
    name: 'grep',
    label: 'search',
    count: 'searches',
    start: (input, name) => ({ risk: 'read-only', detail: searchDetail(input, name) }),
    description:
      'Search file contents. scope "local" searches the workspace; scope "remote" searches target hosts over SFTP. Use this to locate code, symbols, and text before reading whole files.',
    input: z
      .object({
        scope,
        hosts,
        pattern: z.string().min(1).describe('Regular expression or literal text to match in file contents.'),
        path: z
          .string()
          .optional()
          .describe(
            'File or directory to search. Local paths are workspace-relative; remote paths are on the host. Defaults to the workspace or home directory.',
          ),
        include: z
          .string()
          .optional()
          .describe('Glob pattern to filter files, for example "*.ts" or "*.{ts,tsx}".'),
        literal: z.boolean().optional().describe('Treat pattern as exact text instead of a regular expression.'),
        caseSensitive: z.boolean().optional().describe('Use case-sensitive matching (default true).'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Maximum matching lines to return (default 200, maximum 200).'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.grep(input, context),
  }),
  defineTool({
    name: 'read_file',
    label: 'read',
    count: 'reads',
    start: (input) => ({ risk: 'read-only', detail: text(input, 'path') || '.', verb: 'read' }),
    description:
      'Read a text file. Use line_offset and line_limit for numbered line ranges, or offset and max_bytes for byte ranges. scope "local" reads a workspace-relative file; scope "remote" reads a path on each target host. Prefer grep and glob to find relevant files before reading.',
    input: z
      .object({
        scope,
        hosts,
        path: z.string().min(1),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Byte offset to start reading from. Use with max_bytes to read later sections of a large file.'),
        line_offset: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('1-based line to start reading from. Use with line_limit instead of byte offsets.'),
        line_limit: z
          .number()
          .int()
          .min(1)
          .max(2_000)
          .optional()
          .describe('Number of lines to read (default 200, maximum 2000).'),
        max_bytes: z
          .number()
          .min(1)
          .optional()
          .describe('Maximum bytes to return (capped by opsh config). The read is truncated, not rejected, when the file is larger.'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.readFile(input, context),
  }),
  defineTool({
    name: 'read_output',
    label: 'output',
    count: 'reads',
    start: (input, name) => ({ detail: text(input, 'id') || name }),
    description:
      'Read more of a redacted command output when a run_command or local command result was truncated. Use the output_id shown in that result. Local, remote, and streamed output are already redacted.',
    input: z
      .object({
        id: z.string().min(1).describe('Output id from a truncated tool result, for example out_1a2b3c4d.'),
        stream: z.enum(['stdout', 'stderr']).optional().describe('Stream to read. Defaults to stdout.'),
        offset: z.number().int().min(0).optional().describe('Byte offset to start reading from.'),
        max_bytes: z
          .number()
          .min(1)
          .optional()
          .describe('Maximum bytes to return (default 64 KiB, capped by opsh config).'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.readOutput(input, context),
  }),
  defineTool({
    name: 'webfetch',
    label: 'fetch',
    count: 'other',
    start: (input, name) => ({ detail: text(input, 'url') || name }),
    description:
      'Fetch an HTTP or HTTPS URL and return text (HTML is reduced to text). Build mode only. The destination follows safety.egress; a destination outside the inventory and egress allowlist asks for approval, and redirects are checked before they are followed. Responses are limited to 1 MiB.',
    input: z
      .object({
        url: z
          .string()
          .min(1)
          .max(4_096)
          .describe('HTTP or HTTPS URL. Credentials are not allowed in the URL.'),
        timeout: z
          .number()
          .min(1)
          .max(120)
          .optional()
          .describe('Timeout in seconds. Defaults to 30, maximum 120.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.webFetch(input, context),
  }),
  defineTool({
    name: 'list_jobs',
    label: 'jobs',
    count: 'other',
    start: (input) => ({ detail: input.all === true ? 'all' : 'active' }),
    description:
      'List background jobs in this workspace. By default only active jobs are shown; set all true to include finished jobs. Use job_wait to wait for one, job_output to read it, and job_stop to cancel one started by this task.',
    input: z
      .object({
        all: z.boolean().optional().describe('Include finished jobs. Defaults to false.'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.listJobs(input, context),
  }),
  defineTool({
    name: 'job_output',
    label: 'job output',
    count: 'other',
    start: (input, name) => ({ detail: text(input, 'id') || name }),
    description:
      'Read output from a background run_command. The run_id is shown in the start result and by list_jobs. Output is redacted and follows the configured output cap.',
    input: z
      .object({
        id: z.string().min(1).describe('Run id returned by a background run_command.'),
        stream: z.enum(['stdout', 'stderr']).optional().describe('Stream to read. Defaults to stdout.'),
        offset: z.number().int().min(0).optional().describe('Byte offset to start reading from.'),
        max_bytes: z
          .number()
          .min(1)
          .optional()
          .describe('Maximum bytes to return (default 64 KiB, capped by opsh config).'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.jobOutput(input, context),
  }),
  defineTool({
    name: 'job_stop',
    label: 'stop job',
    count: 'other',
    start: (input, name) => ({ detail: text(input, 'id') || name }),
    description:
      'Stop a background job started by this task. Jobs owned by other tasks are operator-controlled and must be killed with "opsh runs kill".',
    input: z.object({ id: z.string().min(1).describe('Run id to stop.') }).strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.jobStop(input, context),
  }),
  defineTool({
    name: 'job_wait',
    label: 'wait job',
    count: 'other',
    start: (input, name) => ({ detail: text(input, 'id') || name }),
    description:
      'Block until a background run_command finishes, then return its final status and retained output. Prefer this over repeatedly polling job_output; if the timeout expires while the job is still running, continue other work or call job_wait again.',
    input: z
      .object({
        id: z.string().min(1).describe('Run id returned by a background run_command.'),
        timeout: z
          .number()
          .min(1)
          .max(300)
          .optional()
          .describe('Maximum seconds to wait. Defaults to 60, maximum 300.'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: false,
    handler: (executor, input, context) => executor.jobWait(input, context),
  }),
  defineTool({
    name: 'write_file',
    label: 'write',
    count: 'edits',
    start: (input) => ({ risk: 'modifying', detail: text(input, 'path') || '.', verb: 'write' }),
    description:
      'Write a text file. scope "local" writes inside the workspace; scope "remote" writes to target hosts. A diff is shown and the user must approve every write. Existing files keep their mode and ownership unless mode is provided. Prefer edit_file for small changes.',
    input: z
      .object({
        scope,
        hosts,
        path: z.string().min(1),
        sudo: fileSudo,
        content: z.string(),
        mode: z
          .number()
          .int()
          .min(0)
          .max(0o777)
          .optional()
          .describe('Optional Unix mode, e.g. 420 for 0644. Omit to preserve an existing file mode.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.writeFile(input, context),
  }),
  defineTool({
    name: 'edit_file',
    label: 'edit',
    count: 'edits',
    start: (input) => ({ risk: 'modifying', detail: text(input, 'path') || '.', verb: 'edit' }),
    description:
      'Edit a text file by replacing an exact old_text block with new_text. By default old_text must occur exactly once; set replace_all true to replace every occurrence. scope "local" edits a workspace file; scope "remote" edits a target file. It shows a precise diff and preserves the existing mode.',
    input: z
      .object({
        scope,
        hosts,
        path: z.string().min(1),
        sudo: fileSudo,
        old_text: z
          .string()
          .min(1)
          .describe('Exact existing text to replace. It must occur exactly once unless replace_all is true.'),
        new_text: z.string().describe('Replacement text. Use an empty string to delete.'),
        replace_all: z
          .boolean()
          .optional()
          .describe('Replace every occurrence of old_text instead of requiring exactly one. Defaults to false.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.editFile(input, context),
  }),
  defineTool({
    name: 'multi_edit',
    label: 'multi-edit',
    count: 'edits',
    start: (input) => ({ risk: 'modifying', detail: text(input, 'path') || '.', verb: 'multi-edit' }),
    description:
      'Apply several exact edits to one file in a single approval and one diff. Each old_text must match exactly once unless replace_all is true; edits run in order. scope "local" edits a workspace file; scope "remote" edits a target file. Use this instead of several edit_file calls for related changes.',
    input: z
      .object({
        scope,
        hosts,
        path: z.string().min(1),
        sudo: fileSudo,
        edits: z
          .array(
            z
              .object({
                old_text: z.string().min(1).describe('Exact existing text to replace.'),
                new_text: z.string().describe('Replacement text. Use an empty string to delete.'),
                replace_all: z.boolean().optional().describe('Replace every occurrence in this step.'),
              })
              .strict(),
          )
          .min(1)
          .max(100)
          .describe('Ordered edits applied to the file.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.multiEdit(input, context),
  }),
  defineTool({
    name: 'delete_file',
    label: 'delete',
    count: 'edits',
    start: (input) => ({ risk: 'destructive', detail: text(input, 'path') || '.' }),
    description:
      'Delete a file or directory. scope "local" moves it to .opsh/trash inside the workspace; scope "remote" deletes it permanently over SFTP on each target host. Deletion always requires approval; set recursive true for directories.',
    input: z
      .object({
        scope,
        hosts,
        path: z.string().min(1),
        recursive: z.boolean().optional().describe('Required for directories. Defaults to false.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.deleteFile(input, context),
  }),
  defineTool({
    name: 'move_file',
    label: 'move',
    count: 'edits',
    start: (input) => ({
      risk: 'modifying',
      detail: `${text(input, 'from') || '.'} -> ${text(input, 'to') || '.'}`,
    }),
    description:
      'Move or rename a file or directory. scope "local" moves it within the workspace; scope "remote" renames it over SFTP on each target host. An existing destination is refused. Moving always requires approval.',
    input: z
      .object({
        scope,
        hosts,
        from: z.string().min(1).describe('Existing path.'),
        to: z.string().min(1).describe('Destination path.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.moveFile(input, context),
  }),
  defineTool({
    name: 'mkdir',
    label: 'mkdir',
    count: 'edits',
    start: (input) => ({ risk: 'modifying', detail: text(input, 'path') || '.' }),
    description:
      'Create a directory. scope "local" creates it inside the workspace; scope "remote" creates it over SFTP on each target host. Creating a directory requires approval.',
    input: z
      .object({
        scope,
        hosts,
        path: z.string().min(1),
        recursive: z.boolean().optional().describe('Create missing parents when true. Defaults to true.'),
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    handler: (executor, input, context) => executor.mkdir(input, context),
  }),
  defineTool({
    name: 'upload_file',
    label: 'upload',
    count: 'other',
    start: (input) => ({
      risk: 'modifying',
      detail: `${text(input, 'local_path') || '.'} -> ${text(input, 'remote_path') || '.'}`,
      verb: 'upload',
    }),
    description:
      'Upload a file of any type or a whole directory, up to 1 GiB, from the active local workspace to remote hosts. The operator must approve the transfer. Each file is replaced atomically and keeps its mode and owner; a single new file gets mode 0644. The contents of a directory are merged into remote_path, which is created if missing; other remote files stay and links are skipped. Use this for archives, packages, and binaries instead of encoding them into commands.',
    input: z
      .object({
        hosts: z.array(z.string()).min(1),
        local_path: z.string().min(1).describe('Workspace-relative local file or directory.'),
        remote_path: z.string().min(1).describe('Absolute remote path.'),
        sudo: fileSudo,
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    requires: 'both',
    handler: (executor, input, context) => executor.uploadFile(input, context),
  }),
  defineTool({
    name: 'download_file',
    label: 'download',
    count: 'other',
    start: (input) => ({
      risk: 'modifying',
      detail: `${text(input, 'remote_path') || '.'} -> ${text(input, 'local_path') || '.'}`,
      verb: 'download',
    }),
    description:
      'Download a file of any type or a whole directory, up to 1 GiB, from a remote host into the active local workspace. The contents of a directory are merged into local_path; links are skipped. The operator must approve the transfer. Returns the size and, for one file, the first 32 characters of the SHA-256; use read_file with scope "local" to inspect a text file.',
    input: z
      .object({
        hosts: z.array(z.string()).min(1),
        remote_path: z.string().min(1).describe('Absolute remote path.'),
        local_path: z.string().min(1).describe('Workspace-relative destination.'),
        sudo: fileSudo,
      })
      .strict(),
    availableInPlan: false,
    blockedInPlan: true,
    parallelSafe: false,
    requires: 'both',
    handler: (executor, input, context) => executor.downloadFile(input, context),
  }),
  defineTool({
    name: 'use_skill',
    label: 'skill',
    count: 'reads',
    start: (input, name) => ({
      risk: 'read-only',
      detail: text(input, 'id') || name,
      verb: 'load',
    }),
    description:
      'Load the full instructions for an available skill by exact id, or read one supporting file inside that skill directory with file (relative to the skill directory). Skills are guidance, not policy; commands and edits they suggest still require the normal tool approvals.',
    input: z
      .object({
        id: z.string().min(1).describe('Skill id from AVAILABLE SKILLS.'),
        file: z
          .string()
          .min(1)
          .optional()
          .describe('Optional supporting file relative to the skill directory, such as references/checklist.md.'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: true,
    handler: (executor, input, context) => executor.useSkill(input, context),
  }),
  defineTool({
    name: 'ask_user',
    label: 'ask',
    count: 'other',
    start: (input, name) => ({ detail: text(input, 'question') || name }),
    description: 'Ask the operator a question when a decision or missing information blocks safe execution.',
    input: z
      .object({
        question: z.string().min(1),
        options: z.array(z.string()).optional().describe('Optional suggested answers.'),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: false,
    handler: (executor, input, context) => executor.askUser(input, context),
  }),
  defineTool({
    name: 'update_todo',
    label: 'todo',
    count: 'other',
    start: (input, name) => ({
      detail: Array.isArray(input.todos) ? `${input.todos.length} step(s)` : name,
    }),
    description:
      'Maintain a short step list for a multi-step task. Send the full list each time; an empty list clears it. This is model-visible progress, not an approval.',
    input: z
      .object({
        todos: z
          .array(
            z
              .object({
                content: z.string().min(1).describe('Brief description of the step.'),
                status: z
                  .enum(['pending', 'in_progress', 'completed', 'cancelled'])
                  .describe('Current step status.'),
              })
              .strict(),
          )
          .max(100),
      })
      .strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: false,
    handler: (executor, input, context) => executor.updateTodo(input, context),
  }),
  defineTool({
    name: 'summarize',
    label: 'summary',
    count: 'other',
    start: () => ({ detail: '' }),
    description:
      'Finish the task with a concise report of findings, per-host impact, failures, skipped hosts, and recommended next actions. Optional: a plain final assistant message also ends the task.',
    input: z.object({ findings: z.string().min(1) }).strict(),
    availableInPlan: true,
    blockedInPlan: false,
    parallelSafe: false,
    handler: (executor, input, context) => executor.summarize(input, context),
  }),
];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

function mcpFallbackLabel(name: string): string {
  if (!name.startsWith('mcp__')) return name;
  const parts = name.slice('mcp__'.length).split('__');
  if (parts.length < 2) return name;
  return `mcp ${parts[0]}/${parts.slice(1).join('__')}`;
}

export interface ToolStartInfo {
  /** Full human-readable line, kept for activity history and older transcripts. */
  summary: string;
  risk?: ToolRisk;
  /** Clean detail without the risk prefix or verb. */
  detail: string;
  /** Verb and detail, without the risk. */
  label: string;
}

/**
 * A per-task catalog of built-in tools plus dynamic tools such as MCP tools.
 * Built-in names always win over dynamic definitions.
 */
export class ToolCatalog {
  private readonly all: readonly ToolSpec[];
  private readonly byName: Map<string, ToolSpec>;

  constructor(extra: readonly ToolSpec[] = []) {
    const map = new Map(BY_NAME);
    const extras: ToolSpec[] = [];
    for (const spec of extra) {
      if (map.has(spec.name)) continue;
      map.set(spec.name, spec);
      extras.push(spec);
    }
    this.byName = map;
    this.all = extras.length > 0 ? [...TOOLS, ...extras] : TOOLS;
  }

  spec(name: string): ToolSpec | undefined {
    return this.byName.get(name);
  }

  label(name: string): string {
    return this.byName.get(name)?.label ?? mcpFallbackLabel(name);
  }

  countKey(name: string): ToolCountKey {
    return this.byName.get(name)?.count ?? 'other';
  }

  startInfo(
    name: string,
    input: Record<string, unknown>,
    commandRisk?: ToolRisk,
  ): ToolStartInfo {
    const spec = this.byName.get(name);
    const { risk, detail, verb } = spec?.start(input, name, commandRisk) ?? {
      detail: mcpFallbackLabel(name),
    };
    const label = verb ? `${verb} ${detail}` : detail;
    return { summary: risk ? `${risk}: ${label}` : label, detail, label, ...(risk ? { risk } : {}) };
  }

  isParallel(name: string): boolean {
    return this.byName.get(name)?.parallelSafe === true;
  }

  /**
   * Tools offered to the model. Read-only sessions never expose file writes,
   * uploads/downloads, MCP mutations, or plan approval: in plan mode the plan
   * is the answer. Unified operations stay available when either a workspace
   * or a target set exists; the handler rejects a scope that is unavailable.
   */
  definitionsForMode(
    readOnly: boolean,
    hasWorkspace = false,
    hasTargets = true,
    hasSkills = false,
  ): LLMToolDefinition[] {
    return this.all.filter((tool) => {
      if (tool.name === 'use_skill') {
        if (!hasSkills) return false;
      } else if (!hasWorkspace && !hasTargets) {
        return false;
      }
      if (tool.requires === 'both' && (!hasWorkspace || !hasTargets)) return false;
      if (readOnly && !tool.availableInPlan) return false;
      return true;
    }).map((tool) => tool.definition);
  }
}

export const DEFAULT_TOOL_CATALOG = new ToolCatalog();

export function toolSpec(name: string): ToolSpec | undefined {
  return DEFAULT_TOOL_CATALOG.spec(name);
}

/** Friendly label; unknown names stay readable instead of disappearing. */
export function toolLabel(name: string): string {
  return DEFAULT_TOOL_CATALOG.label(name);
}

/** Count bucket of a tool; unknown names are `other`. */
export function toolCountKey(name: string): ToolCountKey {
  return DEFAULT_TOOL_CATALOG.countKey(name);
}

/** Presentation metadata for a tool call before its handler runs. The caller redacts it. */
export function toolStartInfo(
  name: string,
  input: Record<string, unknown>,
  commandRisk?: ToolRisk,
): ToolStartInfo {
  return DEFAULT_TOOL_CATALOG.startInfo(name, input, commandRisk);
}

/** Names that may run together in one model round. */
export function isParallelTool(name: string): boolean {
  return DEFAULT_TOOL_CATALOG.isParallel(name);
}

/**
 * Tools offered to the model. Read-only sessions never expose file writes,
 * uploads/downloads, or plan approval: in plan mode the plan is the answer.
 * Unified operations stay available when either a workspace or a target set
 * exists; the handler rejects a scope that is unavailable.
 */
export function toolsForMode(
  readOnly: boolean,
  hasWorkspace = false,
  hasTargets = true,
  hasSkills = false,
  extraTools: readonly ToolSpec[] = [],
): LLMToolDefinition[] {
  const catalog = extraTools.length > 0 ? new ToolCatalog(extraTools) : DEFAULT_TOOL_CATALOG;
  return catalog.definitionsForMode(readOnly, hasWorkspace, hasTargets, hasSkills);
}
