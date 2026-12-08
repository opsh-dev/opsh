import { createHash } from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { classifyReadPath } from '../../safety/paths.js';
import type { Workspace } from '../../core/workspace.js';
import { mapLimit } from '../../util/mapLimit.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

const MAX_LOCAL_BYTES = 1_048_576;
const MAX_DIFF_CHARS = 20_000;

function workspaceOf(context: ToolContext): Workspace | undefined {
  return context.workspace;
}

function blocked(tool: string, reason: string): ToolResult {
  return {
    tool,
    ok: false,
    summary: reason,
    results: [
      {
        host: 'local',
        status: 'blocked',
        exitCode: null,
        durationMs: 0,
        stdout: '',
        stderr: '',
        skippedReason: reason,
      },
    ],
  };
}

function localResult(
  tool: string,
  summary: string,
  text: string,
  started: number,
  ok = true,
): ToolResult {
  return {
    tool,
    ok,
    summary,
    results: [
      {
        host: 'local',
        status: ok ? 'ok' : 'failed',
        exitCode: ok ? 0 : 1,
        durationMs: Date.now() - started,
        stdout: text,
        stderr: '',
      },
    ],
  };
}

function hash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function diffText(path: string, previous: string, next: string): string {
  const diff = createTwoFilesPatch(
    `/${path} (current)`,
    `/${path} (new)`,
    previous,
    next,
    previous ? '' : 'new file',
    '',
    { context: 3, timeout: 500, maxEditLength: MAX_DIFF_CHARS },
  );
  const text = diff ?? 'No inline diff available; review the new content before approving.';
  return text.length > MAX_DIFF_CHARS
    ? `${text.slice(0, MAX_DIFF_CHARS)}\n… diff truncated`
    : text;
}

async function auditLocal(
  runtime: ToolRuntime,
  context: ToolContext,
  action: 'local-read' | 'local-write' | 'upload' | 'download',
  command: string,
  decision: 'allow' | 'deny',
  path: string,
  approval?: CommandApprovalResult,
  host = 'local',
): Promise<void> {
  await runtime.writeAudit({
    ts: new Date().toISOString(),
    taskId: context.taskId,
    host,
    command: runtime.options.redactor.redact(command),
    risk: action === 'local-write' ? 'modifying' : 'read-only',
    approvalSource: approval?.source ?? 'auto',
    exitCode: decision === 'allow' ? 0 : null,
    durationMs: 0,
    timedOut: false,
    userPrompt: runtime.options.redactor.redact(context.prompt),
    cwd: process.cwd(),
    action,
    decision,
    path: runtime.options.redactor.redact(path),
    ...(approval?.rule ? { policyRule: approval.rule } : {}),
    ...(approval?.capabilities ? { capabilities: approval.capabilities } : {}),
    ...(context.planHash ? { planHash: context.planHash } : {}),
  });
}

export async function localList(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return blocked('local_list', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const started = Date.now();
  try {
    const entries = await workspace.list(path, { includeFiles: true });
    const text =
      entries.length === 0
        ? '(empty)'
        : entries
            .map(
              (entry) =>
                `${entry.type === 'directory' ? 'd' : '-'} ${entry.path}${entry.size !== undefined ? ` (${entry.size} bytes)` : ''}`,
            )
            .join('\n');
    return localResult('local_list', `Listed ${entries.length} local entries`, text, started);
  } catch (error) {
    return blocked('local_list', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localRead(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return blocked('local_read_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  if (!path) return blocked('local_read_file', 'path must be a non-empty string');
  const maxBytes =
    typeof input.max_bytes === 'number' && input.max_bytes > 0
      ? Math.min(input.max_bytes, MAX_LOCAL_BYTES)
      : MAX_LOCAL_BYTES;
  const started = Date.now();
  let approval: CommandApprovalResult | undefined;
  try {
    const absolute = workspace.resolve(path);
    if (classifyReadPath(absolute) === 'sensitive') {
      approval = await runtime.options.approvals.approveLocalRead(absolute, context.signal);
      if (!approval.approved) {
        await auditLocal(runtime, context, 'local-read', `local_read_file ${path}`, 'deny', path, approval);
        return blocked('local_read_file', approval.reason ?? 'Local read denied');
      }
    }
    const file = await workspace.readText(path, maxBytes);
    const content = runtime.options.redactor.redact(file.content);
    await auditLocal(
      runtime,
      context,
      'local-read',
      `local_read_file ${path}`,
      'allow',
      path,
      approval,
    );
    return localResult(
      'local_read_file',
      `Read ${path} (${file.size} bytes${file.truncated ? ', truncated' : ''})`,
      content,
      started,
    );
  } catch (error) {
    return blocked('local_read_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localWrite(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return blocked('local_write_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const content = typeof input.content === 'string' ? input.content : undefined;
  const mode =
    typeof input.mode === 'number' &&
    Number.isInteger(input.mode) &&
    input.mode >= 0 &&
    input.mode <= 0o777
      ? input.mode
      : undefined;
  if (!path) return blocked('local_write_file', 'path must be a non-empty string');
  if (content === undefined) return blocked('local_write_file', 'content must be a string');
  if (Buffer.byteLength(content, 'utf8') > MAX_LOCAL_BYTES) {
    return blocked('local_write_file', 'content exceeds the 1 MiB local write limit');
  }
  const started = Date.now();
  let previous = '';
  let previousExists = false;
  try {
    try {
      previous = (await workspace.readText(path, MAX_LOCAL_BYTES)).content;
      previousExists = true;
    } catch (error) {
      if (!/no such file|not found|ENOENT/i.test((error as Error).message)) throw error;
      previous = '';
    }
    const approval = await runtime.options.approvals.approveLocalWrite(
      workspace.resolve(path),
      diffText(path, previous, content),
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'local-write', `local_write_file ${path}`, 'deny', path, approval);
      return blocked('local_write_file', approval.reason ?? 'Local write denied');
    }
    const written = await workspace.writeAtomic(path, content, {
      ...(mode !== undefined ? { mode } : {}),
      expected: { exists: previousExists, hash: hash(previous) },
    });
    await auditLocal(
      runtime,
      context,
      'local-write',
      `local_write_file ${path} (${written.size} bytes)`,
      'allow',
      path,
      approval,
    );
    return {
      ...localResult('local_write_file', `Wrote ${written.size} bytes to ${path}`, '', started),
      data: written,
    };
  } catch (error) {
    return blocked('local_write_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localEdit(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return blocked('local_edit_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const oldText = typeof input.old_text === 'string' ? input.old_text : undefined;
  const newText = typeof input.new_text === 'string' ? input.new_text : undefined;
  if (!path) return blocked('local_edit_file', 'path must be a non-empty string');
  if (!oldText) return blocked('local_edit_file', 'old_text must be a non-empty string');
  if (newText === undefined) return blocked('local_edit_file', 'new_text must be a string');
  const started = Date.now();
  try {
    const previous = await workspace.readText(path, MAX_LOCAL_BYTES);
    const first = previous.content.indexOf(oldText);
    if (first < 0 || previous.content.indexOf(oldText, first + oldText.length) >= 0) {
      return blocked('local_edit_file', 'old_text must match exactly once');
    }
    const next = `${previous.content.slice(0, first)}${newText}${previous.content.slice(first + oldText.length)}`;
    const approval = await runtime.options.approvals.approveLocalWrite(
      workspace.resolve(path),
      diffText(path, previous.content, next),
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'local-write', `local_edit_file ${path}`, 'deny', path, approval);
      return blocked('local_edit_file', approval.reason ?? 'Local edit denied');
    }
    const written = await workspace.writeAtomic(path, next, {
      mode: previous.mode,
      expected: { exists: true, hash: previous.hash },
    });
    await auditLocal(
      runtime,
      context,
      'local-write',
      `local_edit_file ${path} (${written.size} bytes)`,
      'allow',
      path,
      approval,
    );
    return localResult('local_edit_file', `Edited ${path}`, '', started);
  } catch (error) {
    return blocked('local_edit_file', runtime.options.redactor.redact((error as Error).message));
  }
}

interface Snapshot {
  exists: boolean;
  size: number;
  mode: number;
  hash: string;
}

async function remoteSnapshot(
  runtime: ToolRuntime,
  host: string,
  path: string,
): Promise<Snapshot> {
  try {
    const file = await runtime.options.sessions.readFile(
      host,
      path,
      MAX_LOCAL_BYTES + 1,
      runtime.options.config.commandTimeoutMs,
    );
    if (file.truncated) throw new Error(`remote file is larger than ${MAX_LOCAL_BYTES} bytes`);
    return { exists: true, size: file.size, mode: file.mode ?? 0o644, hash: hash(file.content) };
  } catch (error) {
    if (/no such file|not found/i.test((error as Error).message)) {
      return { exists: false, size: 0, mode: 0o644, hash: hash('') };
    }
    throw error;
  }
}

export async function uploadFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return blocked('upload_file', 'No local workspace is active.');
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    return runtime.blockedResult('upload_file', validation.blocked, `BLOCKED: target outside the task: ${validation.blocked.join(', ')}`);
  }
  const localPath = typeof input.local_path === 'string' ? input.local_path.trim() : '';
  const remotePath = typeof input.remote_path === 'string' ? input.remote_path.trim() : '';
  if (!localPath) return blocked('upload_file', 'local_path must be a non-empty string');
  if (!remotePath) return blocked('upload_file', 'remote_path must be a non-empty string');
  const started = Date.now();
  try {
    const file = await workspace.readText(localPath, MAX_LOCAL_BYTES);
    const connected = validation.hosts.filter(
      (host) => runtime.options.sessions.status(host) === 'connected',
    );
    if (connected.length === 0) {
      return runtime.blockedResult('upload_file', validation.hosts, 'No connected hosts.');
    }
    const localHash = hash(file.content);
    const approval = await runtime.options.approvals.approveTransfer(
      'upload',
      localPath,
      remotePath,
      connected,
      file.size,
      localHash,
      file.content.length <= 20_000 ? file.content : undefined,
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'upload', `upload_file ${localPath} -> ${remotePath}`, 'deny', localPath, approval);
      return runtime.blockedResult('upload_file', validation.hosts, approval.reason ?? 'Upload denied');
    }
    const results: ToolHostResult[] = await mapLimit(
      connected,
      runtime.options.config.concurrency,
      async (host) => {
        const snapshot = await remoteSnapshot(runtime, host, remotePath);
        try {
          const written = await runtime.options.sessions.writeFileAtomic(host, remotePath, file.content, {
            mode: snapshot.mode,
            expected: {
              exists: snapshot.exists,
              size: snapshot.size,
              mode: snapshot.mode,
              hash: snapshot.hash,
            },
            backup: snapshot.exists,
            timeoutMs: runtime.options.config.commandTimeoutMs,
          });
          await runtime.writeAudit({
            ts: new Date().toISOString(),
            taskId: context.taskId,
            host,
            command: runtime.options.redactor.redact(`upload_file ${localPath} -> ${remotePath}`),
            risk: 'modifying',
            approvalSource: approval.source,
            exitCode: 0,
            durationMs: Date.now() - started,
            timedOut: false,
            userPrompt: runtime.options.redactor.redact(context.prompt),
            cwd: process.cwd(),
            action: 'upload',
            decision: 'allow',
            path: runtime.options.redactor.redact(remotePath),
            ...(approval.rule ? { policyRule: approval.rule } : {}),
            ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
            ...(context.planHash ? { planHash: context.planHash } : {}),
          });
          return {
            host,
            status: 'ok' as const,
            exitCode: 0,
            durationMs: Date.now() - started,
            stdout: `Uploaded ${file.size} bytes${written.backupPath ? `, backup ${written.backupPath}` : ''}`,
            stderr: '',
          };
        } catch (error) {
          return {
            host,
            status: 'failed' as const,
            exitCode: null,
            durationMs: Date.now() - started,
            stdout: '',
            stderr: '',
            error: runtime.options.redactor.redact((error as Error).message),
          };
        }
      },
    );
    return {
      tool: 'upload_file',
      ok: results.every((entry) => entry.status === 'ok'),
      summary: `Uploaded ${localPath} to ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
      results,
      data: { localPath, remotePath, size: file.size, hash: localHash },
    };
  } catch (error) {
    return blocked('upload_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function downloadFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return blocked('download_file', 'No local workspace is active.');
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    return runtime.blockedResult('download_file', validation.blocked, `BLOCKED: target outside the task: ${validation.blocked.join(', ')}`);
  }
  const remotePath = typeof input.remote_path === 'string' ? input.remote_path.trim() : '';
  const localPath = typeof input.local_path === 'string' ? input.local_path.trim() : '';
  if (!remotePath) return blocked('download_file', 'remote_path must be a non-empty string');
  if (!localPath) return blocked('download_file', 'local_path must be a non-empty string');
  const started = Date.now();
  try {
    const connected = validation.hosts.filter(
      (host) => runtime.options.sessions.status(host) === 'connected',
    );
    if (connected.length === 0) return runtime.blockedResult('download_file', validation.hosts, 'No connected hosts.');
    if (connected.length !== 1) {
      return runtime.blockedResult(
        'download_file',
        validation.hosts,
        'download_file requires exactly one connected host.',
      );
    }
    const host = connected[0]!;
    const file = await runtime.options.sessions.readFile(
      host,
      remotePath,
      MAX_LOCAL_BYTES,
      runtime.options.config.commandTimeoutMs,
    );
    if (file.truncated) {
      return blocked('download_file', `remote file is larger than ${MAX_LOCAL_BYTES} bytes`);
    }
    if (file.content.includes('\u0000')) {
      return blocked('download_file', 'binary downloads are not supported yet');
    }
    const contentHash = hash(file.content);
    let previous: { exists: boolean; hash: string };
    try {
      const existing = await workspace.readText(localPath, MAX_LOCAL_BYTES);
      previous = { exists: true, hash: existing.hash };
    } catch (error) {
      const message = (error as Error).message;
      if (!/no such file|not found|ENOENT/i.test(message)) {
        return blocked(
          'download_file',
          runtime.options.redactor.redact(`local destination cannot be replaced safely: ${message}`),
        );
      }
      previous = { exists: false, hash: hash('') };
    }
    const approval = await runtime.options.approvals.approveTransfer(
      'download',
      localPath,
      remotePath,
      [host],
      file.size,
      contentHash,
      undefined,
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'download', `download_file ${remotePath} -> ${localPath}`, 'deny', localPath, approval, host);
      return runtime.blockedResult('download_file', validation.hosts, approval.reason ?? 'Download denied');
    }
    const written = await workspace.writeAtomic(localPath, file.content, { expected: previous });
    await runtime.writeAudit({
      ts: new Date().toISOString(),
      taskId: context.taskId,
      host,
      command: runtime.options.redactor.redact(`download_file ${remotePath} -> ${localPath}`),
      risk: 'read-only',
      approvalSource: approval.source,
      exitCode: 0,
      durationMs: Date.now() - started,
      timedOut: false,
      userPrompt: runtime.options.redactor.redact(context.prompt),
      cwd: process.cwd(),
      action: 'download',
      decision: 'allow',
      path: runtime.options.redactor.redact(localPath),
      ...(approval.rule ? { policyRule: approval.rule } : {}),
      ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
      ...(context.planHash ? { planHash: context.planHash } : {}),
    });
    return {
      ...localResult(
        'download_file',
        `Downloaded ${remotePath} from ${host} to ${localPath} (${written.size} bytes)`,
        `path: ${written.path}\nsize: ${written.size} bytes\nsha256: ${contentHash}`,
        started,
      ),
      data: { localPath, remotePath, host, size: written.size, hash: contentHash },
    };
  } catch (error) {
    return blocked('download_file', runtime.options.redactor.redact((error as Error).message));
  }
}
