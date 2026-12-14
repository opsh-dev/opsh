import { createHash } from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import { profileLabel } from '../../core/profile.js';
import { classifyReadPath, classifyWritePath, type PathSensitivity } from '../../safety/paths.js';
import { mapLimit } from '../../util/mapLimit.js';
import { applyEdits, type FileEdit } from './edits.js';
import { sliceLines } from './lines.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

/** Above this input size the inline diff is replaced with a bounded preview. */
export const MAX_DIFF_INPUT_CHARS = 200_000;
const DIFF_TIMEOUT_MS = 500;
const MAX_DIFF_EDIT_LENGTH = 20_000;
const LARGE_WRITE_PREVIEW_CHARS = 6_000;
const WRITE_LIMIT_BYTES = 1024 * 1024;
const TRANSCRIPT_DIFF_CHARS = 12_000;

interface FileSnapshot {
  exists: boolean;
  content: string;
  size: number;
  mode: number;
  uid?: number;
  gid?: number;
  mtimeMs?: number;
  hash: string;
}

function lineCount(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) count++;
  }
  return count;
}

function previewText(text: string): string {
  if (text.length <= LARGE_WRITE_PREVIEW_CHARS) return text;
  const headSize = Math.floor(LARGE_WRITE_PREVIEW_CHARS * 0.75);
  const tailSize = LARGE_WRITE_PREVIEW_CHARS - headSize;
  return `${text.slice(0, headSize)}\n… [preview truncated: ${text.length - LARGE_WRITE_PREVIEW_CHARS} characters not shown] …\n${text.slice(-tailSize)}`;
}

function contentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 2 || code === 'ENOENT' || code === 'NO_SUCH_FILE') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /no such file|not found/i.test(message);
}

/**
 * Build the approval preview for a write. Normal writes get a real unified
 * diff; very large or very different files get a bounded summary instead so a
 * pathological diff cannot freeze the TUI or the agent loop.
 */
export function buildWritePreview(
  oldText: string,
  newText: string,
  host: string,
  path: string,
): { diff: string; abbreviated: boolean } {
  if (oldText.length <= MAX_DIFF_INPUT_CHARS && newText.length <= MAX_DIFF_INPUT_CHARS) {
    const diff = createTwoFilesPatch(
      `/remote/${host}${path} (current)`,
      `/remote/${host}${path} (new)`,
      oldText,
      newText,
      oldText ? '' : 'new file',
      '',
      { context: 3, timeout: DIFF_TIMEOUT_MS, maxEditLength: MAX_DIFF_EDIT_LENGTH },
    );
    if (diff !== undefined) return { diff, abbreviated: false };
  }

  const oldBytes = Buffer.byteLength(oldText, 'utf8');
  const newBytes = Buffer.byteLength(newText, 'utf8');
  const oldSummary = oldText
    ? `${lineCount(oldText)} lines, ${oldBytes} bytes`
    : 'new file';
  const summary = [
    `Large change on ${path} (${host})`,
    `Current: ${oldSummary}`,
    `New: ${lineCount(newText)} lines, ${newBytes} bytes`,
    '',
    'The inline diff was not generated because the change is too large to review in the terminal.',
    'Review the previews below before approving.',
    '',
    '--- current content (preview) ---',
    previewText(oldText) || '(empty)',
    '',
    '--- new content (preview) ---',
    previewText(newText),
  ].join('\n');
  return { diff: summary, abbreviated: true };
}

async function readSnapshot(
  runtime: ToolRuntime,
  host: string,
  path: string,
): Promise<FileSnapshot> {
  try {
    const file = await runtime.options.sessions.readFile(
      host,
      path,
      WRITE_LIMIT_BYTES,
      runtime.options.config.commandTimeoutMs,
    );
    if (file.truncated) {
      throw new Error(
        `existing file is larger than the ${WRITE_LIMIT_BYTES}-byte write limit; refusing to overwrite truncated content`,
      );
    }
    return {
      exists: true,
      content: file.content,
      size: file.size,
      mode: (file.mode ?? 0o644) & 0o777,
      ...(file.uid !== undefined ? { uid: file.uid } : {}),
      ...(file.gid !== undefined ? { gid: file.gid } : {}),
      ...(file.mtimeMs !== undefined ? { mtimeMs: file.mtimeMs } : {}),
      hash: contentHash(file.content),
    };
  } catch (error) {
    if (isMissingFileError(error)) {
      const empty = '';
      return {
        exists: false,
        content: empty,
        size: 0,
        mode: 0o644,
        hash: contentHash(empty),
      };
    }
    throw error;
  }
}

function skipped(host: string): ToolHostResult {
  return {
    host,
    status: 'skipped',
    exitCode: null,
    durationMs: 0,
    stdout: '',
    stderr: '',
    skippedReason: 'Host is not connected',
  };
}

function failed(host: string, started: number, error: unknown): ToolHostResult {
  return {
    host,
    status: 'failed',
    exitCode: null,
    durationMs: Date.now() - started,
    stdout: '',
    stderr: '',
    error: (error as Error).message,
  };
}

/** Record a file action rejected by target containment, before any I/O. */
async function auditContainment(
  runtime: ToolRuntime,
  context: ToolContext,
  action: 'read' | 'write',
  hosts: string[],
  path: string,
): Promise<void> {
  for (const host of hosts) {
    await runtime.writeAudit({
      ts: new Date().toISOString(),
      taskId: context.taskId,
      host,
      command: runtime.options.redactor.redact(`${action === 'read' ? 'read_file' : 'write_file'} ${path} (target denied)`),
      risk: action === 'read' ? 'read-only' : 'modifying',
      approvalSource: 'policy',
      exitCode: null,
      durationMs: 0,
      timedOut: false,
      userPrompt: runtime.options.redactor.redact(context.prompt),
      cwd: runtime.options.cwd ?? process.cwd(),
      action,
      scope: 'remote',
      decision: 'deny',
      rule: 'target.containment',
      path: runtime.options.redactor.redact(path),
      capabilities: action === 'read' ? ['read'] : ['write'],
      ...(context.planHash ? { planHash: context.planHash } : {}),
    });
  }
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const found = text.indexOf(needle, index);
    if (found < 0) return count;
    count += 1;
    index = found + needle.length;
  }
}

async function performWrite(
  runtime: ToolRuntime,
  args: {
    tool: 'write_file' | 'edit_file' | 'multi_edit';
    host: string;
    path: string;
    content: string;
    mode: number;
    previous: FileSnapshot;
    started: number;
    context: ToolContext;
    sensitivity: PathSensitivity;
  },
): Promise<ToolHostResult> {
  const { options } = runtime;
  const { tool, host, path, content, mode, previous, started, context, sensitivity } = args;
  const preview = buildWritePreview(previous.content, content, host, path);
  const approval = await options.approvals.approveWrite(
    host,
    path,
    preview.diff,
    context.signal,
    sensitivity,
  );
  if (!approval.approved) {
    await runtime.writeAudit({
      ts: new Date().toISOString(),
      taskId: context.taskId,
      host,
      command: options.redactor.redact(`${tool} ${path} (denied)`),
      risk: sensitivity === 'critical' ? 'destructive' : 'modifying',
      approvalSource: approval.source,
      exitCode: null,
      durationMs: Date.now() - started,
      timedOut: false,
      userPrompt: options.redactor.redact(context.prompt),
      cwd: options.cwd ?? process.cwd(),
      action: 'write',
      scope: 'remote',
      decision: 'deny',
      path: options.redactor.redact(path),
      ...(approval.rule ? { policyRule: approval.rule } : {}),
      ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
      ...(context.planHash ? { planHash: context.planHash } : {}),
    });
    runtime.emit({ type: 'blocked', name: tool, reason: approval.reason ?? 'Write denied', hosts: [host] });
    return {
      host,
      status: 'blocked',
      exitCode: null,
      durationMs: Date.now() - started,
      stdout: '',
      stderr: '',
      skippedReason: approval.reason ?? 'Write denied',
    };
  }
  const bytes = Buffer.byteLength(content, 'utf8');
  try {
    const written = await options.sessions.writeFileAtomic(host, path, content, {
      mode,
      expected: {
        exists: previous.exists,
        size: previous.size,
        mode: previous.mode,
        ...(previous.uid !== undefined ? { uid: previous.uid } : {}),
        ...(previous.gid !== undefined ? { gid: previous.gid } : {}),
        ...(previous.mtimeMs !== undefined ? { mtimeMs: previous.mtimeMs } : {}),
        hash: previous.hash,
      },
      backup: previous.exists,
      timeoutMs: options.config.commandTimeoutMs,
    });
    const backup = written.backupPath ? `, backup ${written.backupPath}` : '';
    await runtime.writeAudit({
      ts: new Date().toISOString(),
      taskId: context.taskId,
      host,
      command: options.redactor.redact(
        `${tool} ${path} (${bytes} bytes, mode ${mode.toString(8)}${backup})`,
      ),
      risk: sensitivity === 'critical' ? 'destructive' : 'modifying',
      approvalSource: approval.source,
      exitCode: 0,
      durationMs: Date.now() - started,
      timedOut: false,
      userPrompt: options.redactor.redact(context.prompt),
      cwd: options.cwd ?? process.cwd(),
      action: 'write',
      scope: 'remote',
      decision: 'allow',
      path: options.redactor.redact(path),
      ...(approval.rule ? { policyRule: approval.rule } : {}),
      ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
      ...(context.planHash ? { planHash: context.planHash } : {}),
    });
    return {
      host,
      status: 'ok',
      exitCode: 0,
      durationMs: Date.now() - started,
      stdout:
        tool === 'edit_file'
          ? `Edited ${path} (${bytes} bytes)`
          : `Wrote ${bytes} bytes to ${path}`,
      stderr: '',
      ...(!preview.abbreviated && preview.diff.length <= TRANSCRIPT_DIFF_CHARS
        ? { diff: preview.diff }
        : {}),
    };
  } catch (error) {
    return failed(host, started, error);
  }
}

export async function readFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const attemptedPath = typeof input.path === 'string' ? input.path.trim() : '';
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    const malformed = validation.blocked[0]?.startsWith('hosts must') === true;
    if (!malformed) {
      await auditContainment(runtime, context, 'read', validation.blocked, attemptedPath);
    }
    return runtime.blockedResult(
      'read_file',
      validation.blocked,
      malformed
        ? validation.blocked[0]!
        : `BLOCKED: attempted to read outside the current target set: ${validation.blocked.join(', ')}`,
    );
  }
  const path = attemptedPath;
  if (!path) return runtime.blockedResult('read_file', validation.hosts, 'path must be a non-empty string');
  const lineMode = typeof input.line_offset === 'number' || typeof input.line_limit === 'number';
  if (lineMode && (input.offset !== undefined || input.max_bytes !== undefined)) {
    return runtime.blockedResult('read_file', validation.hosts, 'use either line_offset/line_limit or offset/max_bytes, not both');
  }
  const lineOffset =
    typeof input.line_offset === 'number' && input.line_offset > 0
      ? Math.floor(input.line_offset)
      : 1;
  const lineLimit =
    typeof input.line_limit === 'number' && input.line_limit > 0
      ? Math.min(2_000, Math.floor(input.line_limit))
      : 200;
  const resultLimit = Math.max(1_024, (options.config.maxToolResultChars ?? 12_000) - 1_024);
  const requestedBytes =
    typeof input.max_bytes === 'number' && input.max_bytes > 0
      ? Math.min(input.max_bytes, options.config.maxOutputBytes)
      : options.config.maxOutputBytes;
  const maxBytes = Math.min(requestedBytes, resultLimit);
  const offset =
    typeof input.offset === 'number' && input.offset > 0 ? Math.floor(input.offset) : 0;

  const profiles = validation.hosts.map((host) => options.targets.profile(host));
  const unsupported = profiles.find((profile) => !profile.supportsSftp);
  if (unsupported) {
    return runtime.blockedResult(
      'read_file',
      validation.hosts,
      `Target profile ${profileLabel(unsupported)} has no SFTP file access.`,
    );
  }
  const sensitivity: PathSensitivity = profiles.some(
    (profile) => classifyReadPath(path, profile.platform) === 'sensitive',
  )
    ? 'sensitive'
    : 'normal';
  const approval =
    sensitivity === 'sensitive'
      ? await options.approvals.approveRead(validation.hosts, path, context.signal, sensitivity)
      : undefined;
  if (approval && !approval.approved) {
    for (const host of validation.hosts) {
      await runtime.writeAudit({
        ts: new Date().toISOString(),
        taskId: context.taskId,
        host,
        command: options.redactor.redact(`read_file ${path} (denied)`),
        risk: 'read-only',
        approvalSource: approval.source,
        exitCode: null,
        durationMs: 0,
        timedOut: false,
        userPrompt: options.redactor.redact(context.prompt),
        cwd: options.cwd ?? process.cwd(),
        action: 'read',
        scope: 'remote',
        decision: 'deny',
        path: options.redactor.redact(path),
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
        ...(context.planHash ? { planHash: context.planHash } : {}),
      });
    }
    return runtime.blockedResult(
      'read_file',
      validation.hosts,
      approval.reason ?? 'Sensitive read denied',
    );
  }

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') return skipped(host);
    runtime.emit({ type: 'host-start', name: 'read_file', host });
    const started = Date.now();
    try {
      if (lineMode) {
        const file = await options.sessions.readFile(
          host,
          path,
          WRITE_LIMIT_BYTES,
          options.config.commandTimeoutMs,
          0,
        );
        if (file.content.includes('\u0000')) {
          return {
            host,
            status: 'failed',
            exitCode: null,
            durationMs: Date.now() - started,
            stdout: '',
            stderr: '',
            error: 'binary files are not supported by read_file line mode',
          };
        }
        const slice = sliceLines(file.content, lineOffset, lineLimit);
        const note = file.truncated ? ' (file larger than 1 MiB; only the first 1 MiB was scanned)' : '';
        const next = slice.next ? `; next line ${slice.next}` : '';
        const result: ToolHostResult = {
          host,
          status: 'ok',
          exitCode: 0,
          durationMs: Date.now() - started,
          stdout: options.redactor.redact(slice.text || '(no lines in range)'),
          stderr: '',
          ...(file.truncated ? { truncated: true, originalBytes: file.size } : {}),
        };
        runtime.emit({ type: 'host-data', host, stream: 'stdout', chunk: result.stdout });
        await runtime.writeAudit({
          ts: new Date().toISOString(),
          taskId: context.taskId,
          host,
          command: options.redactor.redact(`read_file ${path} lines ${slice.start}-${slice.end}${note}${next}`),
          risk: 'read-only',
          approvalSource: approval?.source ?? 'auto',
          exitCode: 0,
          durationMs: Date.now() - started,
          timedOut: false,
          userPrompt: options.redactor.redact(context.prompt),
          cwd: options.cwd ?? process.cwd(),
          action: 'read',
          scope: 'remote',
          decision: 'allow',
          path: options.redactor.redact(path),
          policyRule: approval?.rule ?? 'read.allow',
          capabilities: approval?.capabilities ?? ['read'],
          ...(context.planHash ? { planHash: context.planHash } : {}),
        });
        return result;
      }
      const file = await options.sessions.readFile(
        host,
        path,
        maxBytes,
        options.config.commandTimeoutMs,
        offset,
      );
      const content = options.redactor.redact(file.content);
      const result: ToolHostResult = {
        host,
        status: 'ok',
        exitCode: 0,
        durationMs: Date.now() - started,
        stdout: content,
        stderr: '',
        ...(file.truncated ? { truncated: true, originalBytes: file.size } : {}),
      };
      runtime.emit({ type: 'host-data', host, stream: 'stdout', chunk: content });
      await runtime.writeAudit({
        ts: new Date().toISOString(),
        taskId: context.taskId,
        host,
        command: options.redactor.redact(`read_file ${path}`),
        risk: 'read-only',
        approvalSource: approval?.source ?? 'auto',
        exitCode: 0,
        durationMs: Date.now() - started,
        timedOut: false,
        userPrompt: options.redactor.redact(context.prompt),
        cwd: options.cwd ?? process.cwd(),
        action: 'read',
        scope: 'remote',
        decision: 'allow',
        path: options.redactor.redact(path),
        policyRule: approval?.rule ?? 'read.allow',
        capabilities: approval?.capabilities ?? ['read'],
        ...(context.planHash ? { planHash: context.planHash } : {}),
      });
      return result;
    } catch (error) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: options.redactor.redact((error as Error).message),
      };
    }
  });
  const result: ToolResult = {
    tool: 'read_file',
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: lineMode
      ? `Read ${options.redactor.redact(path)} lines ${lineOffset}-${lineOffset + lineLimit - 1} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`
      : `Read ${options.redactor.redact(path)}${offset > 0 ? ` from offset ${offset}` : ''} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts${results.some((entry) => entry.truncated) ? ', truncated' : ''}`,
    results,
  };
  return result;
}

export async function writeFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const attemptedPath = typeof input.path === 'string' ? input.path.trim() : '';
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    const malformed = validation.blocked[0]?.startsWith('hosts must') === true;
    if (!malformed) {
      await auditContainment(runtime, context, 'write', validation.blocked, attemptedPath);
    }
    return runtime.blockedResult(
      'write_file',
      validation.blocked,
      malformed
        ? validation.blocked[0]!
        : `BLOCKED: attempted to write outside the current target set: ${validation.blocked.join(', ')}`,
    );
  }
  const path = attemptedPath;
  const content = typeof input.content === 'string' ? input.content : undefined;
  if (!path) return runtime.blockedResult('write_file', validation.hosts, 'path must be a non-empty string');
  if (content === undefined) return runtime.blockedResult('write_file', validation.hosts, 'content must be a string');
  if (Buffer.byteLength(content, 'utf8') > WRITE_LIMIT_BYTES) {
    return runtime.blockedResult('write_file', validation.hosts, 'content exceeds the 1 MiB write limit');
  }
  const unsupportedWrite = validation.hosts
    .map((host) => options.targets.profile(host))
    .find((profile) => !profile.supportsSftp);
  if (unsupportedWrite) {
    return runtime.blockedResult(
      'write_file',
      validation.hosts,
      `Target profile ${profileLabel(unsupportedWrite)} has no SFTP file access.`,
    );
  }
  const explicitMode = typeof input.mode === 'number' ? input.mode : undefined;
  if (explicitMode !== undefined && (!Number.isInteger(explicitMode) || explicitMode < 0 || explicitMode > 0o777)) {
    return runtime.blockedResult('write_file', validation.hosts, 'mode must be an integer between 0 and 0777');
  }

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') return skipped(host);
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'write_file', host, command: `write ${options.redactor.redact(path)}` });
    let previous: FileSnapshot;
    try {
      previous = await readSnapshot(runtime, host, path);
    } catch (error) {
      return failed(host, started, error);
    }
    return performWrite(runtime, {
      tool: 'write_file',
      host,
      path,
      content,
      mode: explicitMode ?? previous.mode,
      previous,
      started,
      context,
      sensitivity: classifyWritePath(path, options.targets.profile(host).platform),
    });
  });
  const result: ToolResult = {
    tool: 'write_file',
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: `Wrote ${options.redactor.redact(path)} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
    results,
  };
  return result;
}

export async function multiEditFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const attemptedPath = typeof input.path === 'string' ? input.path.trim() : '';
  const edits = Array.isArray(input.edits) ? (input.edits as FileEdit[]) : [];
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    const malformed = validation.blocked[0]?.startsWith('hosts must') === true;
    if (!malformed) {
      await auditContainment(runtime, context, 'write', validation.blocked, attemptedPath);
    }
    return runtime.blockedResult(
      'multi_edit',
      validation.blocked,
      malformed
        ? validation.blocked[0]!
        : `BLOCKED: attempted to edit outside the current target set: ${validation.blocked.join(', ')}`,
    );
  }
  const path = attemptedPath;
  if (!path) return runtime.blockedResult('multi_edit', validation.hosts, 'path must be a non-empty string');
  if (edits.length === 0) {
    return runtime.blockedResult('multi_edit', validation.hosts, 'edits must be a non-empty array');
  }
  const unsupported = validation.hosts
    .map((host) => options.targets.profile(host))
    .find((profile) => !profile.supportsSftp);
  if (unsupported) {
    return runtime.blockedResult(
      'multi_edit',
      validation.hosts,
      `Target profile ${profileLabel(unsupported)} has no SFTP file access.`,
    );
  }

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') return skipped(host);
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'multi_edit', host, command: `edit ${options.redactor.redact(path)}` });
    let previous: FileSnapshot;
    try {
      previous = await readSnapshot(runtime, host, path);
    } catch (error) {
      return failed(host, started, error);
    }
    if (!previous.exists) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: `file ${path} does not exist`,
      };
    }
    const applied = applyEdits(previous.content, edits);
    if (!applied.ok) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: applied.error,
      };
    }
    if (applied.content === previous.content) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: 'the edits made no changes',
      };
    }
    if (Buffer.byteLength(applied.content, 'utf8') > WRITE_LIMIT_BYTES) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: 'edited content exceeds the 1 MiB write limit',
      };
    }
    return performWrite(runtime, {
      tool: 'multi_edit',
      host,
      path,
      content: applied.content,
      mode: previous.mode,
      previous,
      started,
      context,
      sensitivity: classifyWritePath(path, options.targets.profile(host).platform),
    });
  });
  return {
    tool: 'multi_edit',
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: `Edited ${options.redactor.redact(path)} (${edits.length} edits) on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
    results,
  };
}

export async function editFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const attemptedPath = typeof input.path === 'string' ? input.path.trim() : '';
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    const malformed = validation.blocked[0]?.startsWith('hosts must') === true;
    if (!malformed) {
      await auditContainment(runtime, context, 'write', validation.blocked, attemptedPath);
    }
    return runtime.blockedResult(
      'edit_file',
      validation.blocked,
      malformed
        ? validation.blocked[0]!
        : `BLOCKED: attempted to edit outside the current target set: ${validation.blocked.join(', ')}`,
    );
  }
  const path = attemptedPath;
  const oldText = typeof input.old_text === 'string' ? input.old_text : undefined;
  const newText = typeof input.new_text === 'string' ? input.new_text : undefined;
  const replaceAll = input.replace_all === true;
  if (!path) return runtime.blockedResult('edit_file', validation.hosts, 'path must be a non-empty string');
  if (oldText === undefined || oldText.length === 0) {
    return runtime.blockedResult('edit_file', validation.hosts, 'old_text must be a non-empty string');
  }
  if (newText === undefined) {
    return runtime.blockedResult('edit_file', validation.hosts, 'new_text must be a string');
  }
  const unsupportedEdit = validation.hosts
    .map((host) => options.targets.profile(host))
    .find((profile) => !profile.supportsSftp);
  if (unsupportedEdit) {
    return runtime.blockedResult(
      'edit_file',
      validation.hosts,
      `Target profile ${profileLabel(unsupportedEdit)} has no SFTP file access.`,
    );
  }

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') return skipped(host);
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'edit_file', host, command: `edit ${options.redactor.redact(path)}` });
    let previous: FileSnapshot;
    try {
      previous = await readSnapshot(runtime, host, path);
    } catch (error) {
      return failed(host, started, error);
    }
    if (!previous.exists) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: `file ${path} does not exist`,
      };
    }
    const matches = countOccurrences(previous.content, oldText);
    if (replaceAll ? matches === 0 : matches !== 1) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: replaceAll
          ? 'old_text was not found'
          : `old_text must match exactly once; found ${matches} matches. Set replace_all true to replace every occurrence`,
      };
    }
    const index = previous.content.indexOf(oldText);
    const nextContent = replaceAll
      ? previous.content.split(oldText).join(newText)
      : `${previous.content.slice(0, index)}${newText}${previous.content.slice(index + oldText.length)}`;
    if (Buffer.byteLength(nextContent, 'utf8') > WRITE_LIMIT_BYTES) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: 'edited content exceeds the 1 MiB write limit',
      };
    }
    return performWrite(runtime, {
      tool: 'edit_file',
      host,
      path,
      content: nextContent,
      mode: previous.mode,
      previous,
      started,
      context,
      sensitivity: classifyWritePath(path, options.targets.profile(host).platform),
    });
  });
  const result: ToolResult = {
    tool: 'edit_file',
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: `Edited ${options.redactor.redact(path)}${replaceAll ? ' (all occurrences)' : ''} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
    results,
  };
  return result;
}
