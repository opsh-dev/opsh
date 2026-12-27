import { profileLabel } from '../../core/profile.js';
import type { RemoteDirectoryEntry } from '../../core/types.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { classifyReadPath, classifyWritePath } from '../../safety/paths.js';
import { mapLimit } from '../../util/mapLimit.js';
import { auditTool } from './audit.js';
import { prepareSudo, runCommand } from './commands.js';
import { hashContent } from './diff.js';
import { applyEdit, applyEdits, type ApplyEditsResult, type FileEdit } from './edits.js';
import {
  HostTarget,
  localPlatform,
  missingFile,
  WorkspaceTarget,
  WRITE_LIMIT_BYTES,
  type FileSnapshot,
  type FileTarget,
  type WritePreview,
} from './fileOps.js';
import { sliceLines } from './lines.js';
import {
  failedHostResult,
  localBlockedResult,
  localToolResult,
  skippedHostResult,
  sftpResult,
} from './results.js';
import type { ToolRuntime } from './runtime.js';
import { openFileScope, operationTimeout, textInput, type FileScope } from './scope.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

const TRANSCRIPT_DIFF_CHARS = 12_000;
const DEFAULT_LINE_LIMIT = 200;
const MAX_LINE_LIMIT = 2_000;

/** What one target did. `summary` and `data` describe a workspace call, which has one target. */
type TargetOutcome =
  | {
      status: 'ok';
      text: string;
      summary: string;
      data?: unknown;
      host?: Partial<ToolHostResult>;
    }
  | { status: 'failed'; reason: string }
  | { status: 'blocked'; reason: string };

/**
 * Run one file operation on the workspace or on each connected host, and turn
 * the outcomes into a tool result. Every thrown error becomes a redacted
 * failure of that target only.
 */
async function onTargets(
  runtime: ToolRuntime,
  scope: FileScope,
  call: {
    tool: string;
    /** Read and replace remote files as root. */
    sudo?: boolean;
    /** Shown while a host is working. */
    activity?: string;
    run(target: FileTarget, started: number): Promise<TargetOutcome>;
    /** Summary of a remote call; a workspace call uses the outcome's own. */
    summary(done: string, results: ToolHostResult[]): string;
  },
): Promise<ToolResult> {
  const { redactor, sessions, config } = runtime.options;
  const attempt = async (target: FileTarget, started: number): Promise<TargetOutcome> => {
    try {
      return await call.run(target, started);
    } catch (error) {
      return { status: 'failed', reason: redactor.redact((error as Error).message) };
    }
  };

  if (scope.workspace) {
    const started = Date.now();
    const outcome = await attempt(new WorkspaceTarget(scope.workspace), started);
    if (outcome.status !== 'ok') return localBlockedResult(call.tool, outcome.reason);
    return {
      ...localToolResult(call.tool, outcome.summary, outcome.text, started),
      ...(outcome.data !== undefined ? { data: outcome.data } : {}),
    };
  }

  const results = await mapLimit(scope.hosts, config.concurrency, async (host): Promise<ToolHostResult> => {
    if (sessions.status(host) !== 'connected') return skippedHostResult(host, 'Host is not connected');
    const started = Date.now();
    runtime.emit({
      type: 'host-start',
      name: call.tool,
      host,
      ...(call.activity ? { command: redactor.redact(call.activity) } : {}),
    });
    const outcome = await attempt(new HostTarget(runtime, host, call.sudo), started);
    if (outcome.status === 'failed') return failedHostResult(host, started, outcome.reason);
    const base = { host, durationMs: Date.now() - started, stderr: '' };
    if (outcome.status === 'blocked') {
      runtime.emit({ type: 'blocked', name: call.tool, reason: outcome.reason, hosts: [host] });
      return { ...base, status: 'blocked', exitCode: null, stdout: '', skippedReason: outcome.reason };
    }
    return { ...base, status: 'ok', exitCode: 0, stdout: outcome.text, ...outcome.host };
  });
  const done = results.filter((entry) => entry.status === 'ok').length;
  return {
    tool: call.tool,
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: redactor.redact(call.summary(`on ${done}/${results.length} hosts`, results)),
    results,
  };
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && value > 0 ? Math.floor(value) : fallback;
}

/** Ask once before a sensitive read, for the workspace file or for the whole host list. */
async function approveSensitiveRead(
  runtime: ToolRuntime,
  context: ToolContext,
  scope: FileScope,
  path: string,
): Promise<CommandApprovalResult | undefined> {
  const { approvals, targets } = runtime.options;
  if (scope.workspace) {
    const absolute = scope.workspace.resolve(path);
    return classifyReadPath(absolute, localPlatform()) === 'sensitive'
      ? approvals.approveLocalRead(absolute, context.signal, 'sensitive')
      : undefined;
  }
  return scope.hosts.some(
    (host) => classifyReadPath(path, targets.profile(host).platform) === 'sensitive',
  )
    ? approvals.approveRead(scope.hosts, path, context.signal, 'sensitive')
    : undefined;
}

export async function readFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { config, redactor } = runtime.options;
  const path = textInput(input, 'path');
  const scope = await openFileScope(runtime, context, input, {
    tool: 'read_file',
    action: 'read',
    verb: 'read',
    capability: 'read',
    path,
  });
  if ('blocked' in scope) return scope.blocked;
  if (!path) return scope.refuse('path must be a non-empty string');
  const lineMode = typeof input.line_offset === 'number' || typeof input.line_limit === 'number';
  if (lineMode && (input.offset !== undefined || input.max_bytes !== undefined)) {
    return scope.refuse('use either line_offset/line_limit or offset/max_bytes, not both');
  }
  const lineOffset = positive(input.line_offset, 1);
  const lineLimit = Math.min(MAX_LINE_LIMIT, positive(input.line_limit, DEFAULT_LINE_LIMIT));
  const offset = positive(input.offset, 0);
  const maxBytes = Math.min(
    positive(input.max_bytes, Infinity),
    config.maxOutputBytes,
    // Leave room for the result header, so the model receives the whole slice.
    Math.max(1_024, (config.maxToolResultChars ?? 12_000) - 1_024),
  );

  let approval: CommandApprovalResult | undefined;
  try {
    approval = await approveSensitiveRead(runtime, context, scope, path);
  } catch (error) {
    if (!scope.workspace) throw error;
    return scope.refuse(redactor.redact((error as Error).message));
  }
  const audit = (target: { host: string; scope: 'local' | 'remote' }, entry: object): Promise<void> =>
    auditTool(runtime, context, {
      host: target.host,
      scope: target.scope,
      command: `read_file ${path}`,
      risk: 'read-only',
      approvalSource: approval?.source ?? 'auto',
      action: 'read',
      path,
      policyRule: approval?.rule ?? 'read.allow',
      capabilities: approval?.capabilities ?? ['read'],
      ...entry,
    });
  if (approval && !approval.approved) {
    const denied = scope.hosts ?? ['local'];
    for (const host of denied) {
      await audit({ host, scope: scope.hosts ? 'remote' : 'local' }, { decision: 'deny' });
    }
    return scope.refuse(approval.reason ?? 'Sensitive read denied');
  }

  return onTargets(runtime, scope, {
    tool: 'read_file',
    run: async (target, started) => {
      const file = await (lineMode
        ? target.read(path, WRITE_LIMIT_BYTES)
        : target.read(path, maxBytes, offset));
      // Remote byte reads stay available for NUL-separated files such as /proc/<pid>/cmdline.
      if ((lineMode || target.scope === 'local') && file.content.includes('\u0000')) {
        return { status: 'failed', reason: `binary files are not supported by read_file: ${path}` };
      }
      let text = file.content;
      let range = '';
      let summary: string;
      if (lineMode) {
        const slice = sliceLines(file.content, lineOffset, lineLimit);
        text = slice.text || '(no lines in range)';
        range = ` lines ${slice.start}-${slice.end}`;
        const next = slice.next ? `; next line ${slice.next}` : '';
        const note = file.truncated ? ' (file larger than 1 MiB; only the first 1 MiB was scanned)' : '';
        summary = `Read ${path}${range} of ${slice.totalLines}${next}${note}`;
      } else {
        const from = offset > 0 ? `, offset ${offset}` : '';
        const next = offset + Buffer.byteLength(file.content, 'utf8');
        summary = `Read ${path} (${file.size} bytes${from}${file.truncated ? `, truncated; next offset ${next}` : ''})`;
      }
      text = redactor.redact(text);
      if (target.scope === 'remote') {
        runtime.emit({ type: 'host-data', host: target.host, stream: 'stdout', chunk: text });
      }
      await audit(target, {
        command: `read_file ${path}${range}`,
        exitCode: 0,
        durationMs: Date.now() - started,
        decision: 'allow',
      });
      return {
        status: 'ok',
        text,
        summary,
        ...(file.truncated ? { host: { truncated: true, originalBytes: file.size } } : {}),
      };
    },
    summary: (done, results) => {
      if (lineMode) return `Read ${path} lines ${lineOffset}-${lineOffset + lineLimit - 1} ${done}`;
      const from = offset > 0 ? ` from offset ${offset}` : '';
      return `Read ${path}${from} ${done}${results.some((entry) => entry.truncated) ? ', truncated' : ''}`;
    },
  });
}

interface PreparedChange {
  previous: FileSnapshot;
  content: string;
  preview: WritePreview;
}

/** Ask once for every prepared host. Hosts with the same old and new content share one diff. */
async function approveChanges(
  runtime: ToolRuntime,
  context: ToolContext,
  scope: FileScope,
  path: string,
  prepared: ReadonlyMap<string, PreparedChange>,
  sudo: boolean,
): Promise<CommandApprovalResult> {
  const { approvals } = runtime.options;
  if (scope.workspace) {
    const absolute = scope.workspace.resolve(path);
    const { preview } = [...prepared.values()][0]!;
    return approvals.approveLocalWrite(
      absolute,
      preview.diff,
      context.signal,
      classifyWritePath(absolute, localPlatform()),
    );
  }
  const changes = new Map<string, { hosts: string[]; diff: string }>();
  for (const [host, { previous, content, preview }] of prepared) {
    const key = JSON.stringify([previous.exists, previous.hash, hashContent(content)]);
    const same = changes.get(key);
    if (same) same.hosts.push(host);
    else changes.set(key, { hosts: [host], diff: preview.diff });
  }
  const critical = [...prepared.keys()].some(
    (host) => new HostTarget(runtime, host).writeSensitivity(path) === 'critical',
  );
  return approvals.approveWrite([...changes.values()], path, context.signal, critical ? 'critical' : 'normal', sudo);
}

/** Why a file change cannot use sudo here, checked before any I/O. */
export function sudoFileError(
  runtime: ToolRuntime,
  hosts: readonly string[],
  path: string,
): string | undefined {
  if (!path.startsWith('/')) return 'path must be absolute when sudo is true';
  const profiles = hosts.map((host) => runtime.options.targets.profile(host));
  const unsupported = profiles.find((profile) => !profile.resolved || !profile.supportsSudo);
  return unsupported && `sudo is not supported on ${profileLabel(unsupported)}.`;
}

/**
 * Shared flow of every text change: snapshot every target, compute the new
 * content, ask once with every diff, then write each target atomically against
 * its approved snapshot, and audit.
 */
async function changeFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
  change: {
    tool: 'write_file' | 'edit_file' | 'multi_edit';
    verb: 'write' | 'edit';
    /** Reason the input is unusable, checked before any I/O. */
    invalid: string | false;
    mode?: number;
    /** New content, or why the change does not apply to this file. */
    apply(previous: string): ApplyEditsResult;
    summary: string;
  },
): Promise<ToolResult> {
  const path = textInput(input, 'path');
  const { tool, verb } = change;
  const scope = await openFileScope(runtime, context, input, {
    tool,
    action: 'write',
    verb,
    capability: 'write',
    path,
  });
  if ('blocked' in scope) return scope.blocked;
  if (!path) return scope.refuse('path must be a non-empty string');
  if (change.invalid) return scope.refuse(change.invalid);
  const sudo = input.sudo === true;
  const sudoError =
    sudo &&
    (scope.workspace ? 'sudo is only supported for remote hosts.' : sudoFileError(runtime, scope.hosts, path));
  if (sudoError) return scope.refuse(sudoError);
  // Plan mode refuses the write below. Do not use root before that.
  const refusedByMode = sudo && runtime.options.approvals.getMode() === 'plan';

  const prepare = async (target: FileTarget): Promise<PreparedChange | string> => {
    if (refusedByMode) {
      return { previous: missingFile(), content: '', preview: { diff: '', abbreviated: false } };
    }
    try {
      const previous = await target.snapshot(path);
      if (verb === 'edit' && !previous.exists) return `file ${path} does not exist`;
      const next = change.apply(previous.content);
      if (!next.ok) return next.error;
      if (Buffer.byteLength(next.content, 'utf8') > WRITE_LIMIT_BYTES) {
        return 'edited content exceeds the 1 MiB write limit';
      }
      return { previous, content: next.content, preview: target.preview(path, previous.content, next.content) };
    } catch (error) {
      return runtime.options.redactor.redact((error as Error).message);
    }
  };
  const { sessions, config } = runtime.options;
  const targets: FileTarget[] = scope.workspace
    ? [new WorkspaceTarget(scope.workspace)]
    : scope.hosts
        .filter((host) => sessions.status(host) === 'connected')
        .map((host) => new HostTarget(runtime, host, sudo));
  if (sudo && !refusedByMode) {
    try {
      await prepareSudo(runtime, targets.map((target) => target.host), context.signal);
    } catch (error) {
      return scope.refuse(runtime.options.redactor.redact((error as Error).message));
    }
  }
  const outcomes = await mapLimit(targets, config.concurrency, prepare);
  const prepared = new Map<string, PreparedChange>();
  const failures = new Map<string, string>();
  targets.forEach((target, index) => {
    const outcome = outcomes[index]!;
    if (typeof outcome === 'string') failures.set(target.host, outcome);
    else prepared.set(target.host, outcome);
  });
  let approval: CommandApprovalResult | undefined;
  if (prepared.size > 0) {
    try {
      approval = await approveChanges(runtime, context, scope, path, prepared, sudo);
    } catch (error) {
      const reason = runtime.options.redactor.redact((error as Error).message);
      for (const host of prepared.keys()) failures.set(host, reason);
    }
  }

  return onTargets(runtime, scope, {
    tool,
    sudo,
    activity: `${verb} ${path}${sudo ? ' with sudo' : ''}`,
    run: async (target, started) => {
      const ready = prepared.get(target.host);
      const failure = failures.get(target.host);
      if (failure !== undefined || !ready || !approval) {
        // A host that connected while the operator was deciding was never approved.
        return { status: 'failed', reason: failure ?? 'The host was not connected when the change was approved' };
      }
      const { previous, content, preview } = ready;
      const { rule, capabilities, source } = approval;
      const bytes = Buffer.byteLength(content, 'utf8');
      const mode = change.mode ?? previous.mode;
      const audit = (entry: { command: string; exitCode: number | null; decision: 'allow' | 'deny' }) =>
        auditTool(runtime, context, {
          host: target.host,
          scope: target.scope,
          risk: target.writeSensitivity(path) === 'critical' ? 'destructive' : 'modifying',
          approvalSource: source,
          durationMs: Date.now() - started,
          action: 'write',
          path,
          ...(rule ? { policyRule: rule } : {}),
          ...(capabilities ? { capabilities } : {}),
          ...entry,
        });
      if (!approval.approved) {
        await audit({ command: `${tool} ${path} (denied)`, exitCode: null, decision: 'deny' });
        return { status: 'blocked', reason: approval.reason ?? 'Write denied' };
      }
      const { backupPath } = await target.writeAtomic(path, content, { mode, previous });
      const backup = backupPath ? `, backup ${backupPath}` : '';
      await audit({
        command: `${tool} ${path} (${bytes} bytes, mode ${mode.toString(8)}${backup}${sudo ? ', sudo' : ''})`,
        exitCode: 0,
        decision: 'allow',
      });
      const written = verb === 'edit' ? change.summary : `Wrote ${bytes} bytes to ${path}`;
      return {
        status: 'ok',
        text: target.scope === 'local' ? '' : written,
        summary: written,
        ...(target.scope === 'local'
          ? { data: { path, size: bytes, mode, ...(backupPath ? { backupPath } : {}) } }
          : {}),
        ...(!preview.abbreviated && preview.diff.length <= TRANSCRIPT_DIFF_CHARS
          ? { host: { diff: preview.diff } }
          : {}),
      };
    },
    summary: (done) => `${change.summary} ${done}`,
  });
}

export function writeFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { content, mode } = input;
  const invalid =
    typeof content !== 'string'
      ? 'content must be a string'
      : Buffer.byteLength(content, 'utf8') > WRITE_LIMIT_BYTES
        ? 'content exceeds the 1 MiB write limit'
        : mode !== undefined &&
            !(typeof mode === 'number' && Number.isInteger(mode) && mode >= 0 && mode <= 0o777)
          ? 'mode must be an integer between 0 and 0777'
          : false;
  return changeFile(runtime, input, context, {
    tool: 'write_file',
    verb: 'write',
    invalid,
    ...(typeof mode === 'number' ? { mode } : {}),
    apply: () => ({ ok: true, content: content as string }),
    summary: `Wrote ${textInput(input, 'path')}`,
  });
}

export function editFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { old_text: oldText, new_text: newText } = input;
  const replaceAll = input.replace_all === true;
  return changeFile(runtime, input, context, {
    tool: 'edit_file',
    verb: 'edit',
    invalid:
      typeof oldText !== 'string' || !oldText
        ? 'old_text must be a non-empty string'
        : typeof newText !== 'string'
          ? 'new_text must be a string'
          : false,
    apply: (previous) =>
      applyEdit(previous, {
        old_text: oldText as string,
        new_text: newText as string,
        replace_all: replaceAll,
      }),
    summary: `Edited ${textInput(input, 'path')}${replaceAll ? ' (all occurrences)' : ''}`,
  });
}

export function multiEdit(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const edits = Array.isArray(input.edits) ? (input.edits as FileEdit[]) : [];
  return changeFile(runtime, input, context, {
    tool: 'multi_edit',
    verb: 'edit',
    invalid: edits.length === 0 && 'edits must be a non-empty array',
    apply: (previous) => applyEdits(previous, edits),
    summary: `Edited ${textInput(input, 'path')} (${edits.length} edits)`,
  });
}

function permissions(mode: number | undefined): string {
  if (mode === undefined) return '?????????';
  const chars = ['r', 'w', 'x'];
  let out = '';
  for (const shift of [6, 3, 0]) {
    for (let index = 0; index < 3; index++) {
      out += (mode >> (shift + (2 - index))) & 1 ? chars[index] : '-';
    }
  }
  return out;
}

/** Stable, model-readable listing that does not depend on a target `ls`. */
function formatDirectoryEntries(entries: RemoteDirectoryEntry[]): string {
  return [...entries]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const type = entry.isSymbolicLink ? 'l' : entry.isDirectory ? 'd' : '-';
      const owner = entry.uid !== undefined ? String(entry.uid) : '-';
      const group = entry.gid !== undefined ? String(entry.gid) : '-';
      const date = entry.mtimeMs
        ? new Date(entry.mtimeMs).toISOString().replace('T', ' ').slice(0, 19)
        : '-';
      const link = entry.isSymbolicLink && entry.longname.includes(' -> ')
        ? entry.longname.slice(entry.longname.indexOf(' -> '))
        : '';
      return `${type}${permissions(entry.mode)} ${owner} ${group} ${String(entry.size).padStart(10)} ${date} ${entry.name}${link}`;
    })
    .join('\n');
}

export async function listFiles(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const path = textInput(input, 'path');
  const directory = path || '.';
  const scope = await openFileScope(runtime, context, input, {
    tool: 'list_files',
    action: 'read',
    verb: 'list',
    capability: 'read',
    path: directory,
  });
  if ('blocked' in scope) return scope.blocked;
  if (scope.workspace) {
    const { workspace } = scope;
    const started = Date.now();
    return onTargets(runtime, scope, {
      tool: 'list_files',
      run: async () => {
        const entries = await workspace.list(path, { includeFiles: true });
        await auditTool(runtime, context, {
          host: 'local',
          scope: 'local',
          command: `list ${directory}`,
          risk: 'read-only',
          exitCode: 0,
          durationMs: Date.now() - started,
          action: 'read',
          decision: 'allow',
          path: directory,
          policyRule: 'read.allow',
          capabilities: ['read'],
        });
        const lines = entries.map(
          (entry) =>
            `${entry.type === 'directory' ? 'd' : '-'} ${entry.path}${entry.size !== undefined ? ` (${entry.size} bytes)` : ''}`,
        );
        return {
          status: 'ok',
          text: lines.join('\n') || '(empty)',
          summary: `Listed ${entries.length} local entries`,
        };
      },
      summary: () => '',
    });
  }
  const { sessions } = runtime.options;
  if (!sessions.listDirectory) {
    return scope.refuse('This transport does not support SFTP directory listing.');
  }
  const timeoutMs = operationTimeout(runtime, input);
  const result = await runCommand(
    runtime,
    { hosts: scope.hosts, command: `list ${directory}` },
    context,
    {
      name: 'list_files',
      action: 'read',
      capabilities: ['read'],
      risk: 'read-only',
      reason: `Lists ${directory} over SFTP.`,
      path: directory,
      execute: async (host) => {
        const started = Date.now();
        return sftpResult(
          formatDirectoryEntries(await sessions.listDirectory!(host, directory, timeoutMs)),
          started,
        );
      },
    },
  );
  return { ...result, summary: `Listed ${directory} on ${scope.hosts.length} host(s)` };
}
