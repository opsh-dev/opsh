import { profileLabel } from '../../core/profile.js';
import { classifyReadPath, classifyWritePath, type PathSensitivity } from '../../safety/paths.js';
import { mapLimit } from '../../util/mapLimit.js';
import { toolAuditEntry } from './audit.js';
import { hashContent } from './diff.js';
import {
  applyTextEdit,
  buildWritePreview,
  executeFileWrite,
  isMissingFileError,
  WRITE_LIMIT_BYTES,
  type FileSnapshot,
  type FileWriteBackend,
} from './fileOps.js';
import { applyEdits, type FileEdit } from './edits.js';
import { failedHostResult, skippedHostResult } from './results.js';

export { buildWritePreview, MAX_DIFF_INPUT_CHARS } from './fileOps.js';

const TRANSCRIPT_DIFF_CHARS = 12_000;
import { sliceLines } from './lines.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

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
      hash: hashContent(file.content),
    };
  } catch (error) {
    if (isMissingFileError(error)) {
      const empty = '';
      return {
        exists: false,
        content: empty,
        size: 0,
        mode: 0o644,
        hash: hashContent(empty),
      };
    }
    throw error;
  }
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
    await runtime.writeAudit(
      toolAuditEntry(context, runtime.options.redactor, runtime.options.cwd, {
        host,
        command: `${action === 'read' ? 'read_file' : 'write_file'} ${path} (target denied)`,
        risk: action === 'read' ? 'read-only' : 'modifying',
        approvalSource: 'policy',
        action,
        scope: 'remote',
        decision: 'deny',
        rule: 'target.containment',
        path,
        capabilities: action === 'read' ? ['read'] : ['write'],
      }),
    );
  }
}

function remoteWriteBackend(runtime: ToolRuntime, host: string): FileWriteBackend {
  return {
    snapshot: (path) => readSnapshot(runtime, host, path),
    writeAtomic: async (path, content, { mode, previous }) => {
      const written = await runtime.options.sessions.writeFileAtomic(host, path, content, {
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
        timeoutMs: runtime.options.config.commandTimeoutMs,
      });
      return {
        size: Buffer.byteLength(content, 'utf8'),
        ...(written.backupPath ? { backupPath: written.backupPath } : {}),
      };
    },
  };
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
  const risk = sensitivity === 'critical' ? 'destructive' : 'modifying';
  let outcome;
  try {
    outcome = await executeFileWrite(remoteWriteBackend(runtime, host), {
      tool,
      path,
      content,
      mode,
      previous,
      preview,
      approve: () => options.approvals.approveWrite(host, path, preview.diff, context.signal, sensitivity),
      onDenied: async (approval) => {
        await runtime.writeAudit(
          toolAuditEntry(context, options.redactor, options.cwd, {
            host,
            command: `${tool} ${path} (denied)`,
            risk,
            approvalSource: approval.source,
            exitCode: null,
            durationMs: Date.now() - started,
            action: 'write',
            scope: 'remote',
            decision: 'deny',
            path,
            ...(approval.rule ? { policyRule: approval.rule } : {}),
            ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
          }),
        );
      },
      onWritten: async (written, approval) => {
        const bytes = Buffer.byteLength(content, 'utf8');
        const backup = written.backupPath ? `, backup ${written.backupPath}` : '';
        await runtime.writeAudit(
          toolAuditEntry(context, options.redactor, options.cwd, {
            host,
            command: `${tool} ${path} (${bytes} bytes, mode ${mode.toString(8)}${backup})`,
            risk,
            approvalSource: approval.source,
            exitCode: 0,
            durationMs: Date.now() - started,
            action: 'write',
            scope: 'remote',
            decision: 'allow',
            path,
            ...(approval.rule ? { policyRule: approval.rule } : {}),
            ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
          }),
        );
      },
    });
  } catch (error) {
    return failedHostResult(host, started, error);
  }
  if (!outcome.approved) {
    runtime.emit({ type: 'blocked', name: tool, reason: outcome.approval.reason ?? 'Write denied', hosts: [host] });
    return {
      host,
      status: 'blocked',
      exitCode: null,
      durationMs: Date.now() - started,
      stdout: '',
      stderr: '',
      skippedReason: outcome.approval.reason ?? 'Write denied',
    };
  }
  const bytes = Buffer.byteLength(content, 'utf8');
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
      await runtime.writeAudit(
        toolAuditEntry(context, options.redactor, options.cwd, {
          host,
          command: `read_file ${path} (denied)`,
          risk: 'read-only',
          approvalSource: approval.source,
          exitCode: null,
          action: 'read',
          scope: 'remote',
          decision: 'deny',
          path,
          ...(approval.rule ? { policyRule: approval.rule } : {}),
          ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
        }),
      );
    }
    return runtime.blockedResult(
      'read_file',
      validation.hosts,
      approval.reason ?? 'Sensitive read denied',
    );
  }

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') return skippedHostResult(host, 'Host is not connected');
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
        await runtime.writeAudit(
          toolAuditEntry(context, options.redactor, options.cwd, {
            host,
            command: `read_file ${path} lines ${slice.start}-${slice.end}${note}${next}`,
            risk: 'read-only',
            approvalSource: approval?.source ?? 'auto',
            exitCode: 0,
            durationMs: Date.now() - started,
            action: 'read',
            scope: 'remote',
            decision: 'allow',
            path,
            policyRule: approval?.rule ?? 'read.allow',
            capabilities: approval?.capabilities ?? ['read'],
          }),
        );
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
      await runtime.writeAudit(
        toolAuditEntry(context, options.redactor, options.cwd, {
          host,
          command: `read_file ${path}`,
          risk: 'read-only',
          approvalSource: approval?.source ?? 'auto',
          exitCode: 0,
          durationMs: Date.now() - started,
          action: 'read',
          scope: 'remote',
          decision: 'allow',
          path,
          policyRule: approval?.rule ?? 'read.allow',
          capabilities: approval?.capabilities ?? ['read'],
        }),
      );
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
    if (options.sessions.status(host) !== 'connected') return skippedHostResult(host, 'Host is not connected');
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'write_file', host, command: `write ${options.redactor.redact(path)}` });
    let previous: FileSnapshot;
    try {
      previous = await readSnapshot(runtime, host, path);
    } catch (error) {
      return failedHostResult(host, started, error);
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
    if (options.sessions.status(host) !== 'connected') return skippedHostResult(host, 'Host is not connected');
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'multi_edit', host, command: `edit ${options.redactor.redact(path)}` });
    let previous: FileSnapshot;
    try {
      previous = await readSnapshot(runtime, host, path);
    } catch (error) {
      return failedHostResult(host, started, error);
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
    if (options.sessions.status(host) !== 'connected') return skippedHostResult(host, 'Host is not connected');
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'edit_file', host, command: `edit ${options.redactor.redact(path)}` });
    let previous: FileSnapshot;
    try {
      previous = await readSnapshot(runtime, host, path);
    } catch (error) {
      return failedHostResult(host, started, error);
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
    const applied = applyTextEdit(previous.content, oldText, newText, replaceAll);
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
    const nextContent = applied.content;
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
