import { spawn } from 'node:child_process';
import type { RiskLevel } from '../../config/types.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { classifyReadPath, classifyWritePath } from '../../safety/paths.js';
import { profileLabel } from '../../core/profile.js';
import type { OperationScope } from '../../core/types.js';
import type { Workspace } from '../../core/workspace.js';
import { mapLimit } from '../../util/mapLimit.js';
import { toolAuditEntry } from './audit.js';
import { hashContent } from './diff.js';
import { applyEdits, type FileEdit } from './edits.js';
import {
  applyTextEdit,
  executeFileWrite,
  localWritePreview,
  WorkspaceFileBackend,
} from './fileOps.js';
import { localBlockedResult, localToolResult } from './results.js';
import { sliceLines } from './lines.js';
import { persistOutput } from './outputs.js';
import type { ToolRuntime } from './runtime.js';
import {
  compileSearchPattern,
  findMatches,
  formatGlob,
  formatGrep,
  globToRegExp,
  matchGlob,
  MAX_SEARCH_BYTES,
  normalizeSearchPattern,
  MAX_SEARCH_FILES,
  searchCommand,
  searchLimit,
  type GrepMatch,
} from './search.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

const MAX_LOCAL_BYTES = 1_048_576;

function workspaceOf(context: ToolContext): Workspace | undefined {
  return context.workspace;
}

async function auditLocal(
  runtime: ToolRuntime,
  context: ToolContext,
  action: 'read' | 'write' | 'delete' | 'move' | 'mkdir' | 'exec' | 'upload' | 'download',
  command: string,
  decision: 'allow' | 'deny',
  path: string,
  approval?: CommandApprovalResult,
  scope: OperationScope = 'local',
  host = 'local',
  risk?: RiskLevel,
): Promise<void> {
  await runtime.writeAudit(
    toolAuditEntry(context, runtime.options.redactor, runtime.options.cwd, {
      host,
      command,
      risk:
        risk ??
        (action === 'read' || action === 'download'
          ? 'read-only'
          : action === 'delete'
            ? 'destructive'
            : 'modifying'),
      approvalSource: approval?.source ?? 'auto',
      exitCode: decision === 'allow' ? 0 : null,
      action,
      scope,
      decision,
      path,
      ...(approval?.rule ? { policyRule: approval.rule } : {}),
      ...(approval?.capabilities ? { capabilities: approval.capabilities } : {}),
    }),
  );
}

export async function localList(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('list_files', 'No local workspace is active.');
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
    return localToolResult('list_files', `Listed ${entries.length} local entries`, text, started);
  } catch (error) {
    return localBlockedResult('list_files', runtime.options.redactor.redact((error as Error).message));
  }
}

interface LocalSearchEntry {
  path: string;
  relative: string;
}

function localSearchEntries(
  workspace: Workspace,
  path: string,
): LocalSearchEntry[] {
  const prefix = path ? workspace.relative(workspace.resolve(path)) : '';
  const entries: LocalSearchEntry[] = [];
  for (const entry of workspace.listTreeSync()) {
    if (entry.type !== 'file') continue;
    if (prefix && entry.path !== prefix && !entry.path.startsWith(`${prefix}/`)) continue;
    const relative = !prefix
      ? entry.path
      : entry.path === prefix
        ? (entry.path.split('/').pop() ?? entry.path)
        : entry.path.slice(prefix.length + 1);
    entries.push({ path: entry.path, relative });
  }
  return entries;
}

export async function localGlob(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('glob', 'No local workspace is active.');
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
  if (!pattern) return localBlockedResult('glob', 'pattern must be a non-empty string');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const limit = searchLimit(input.limit);
  const started = Date.now();
  try {
    const effective = normalizeSearchPattern(pattern, path);
    const matcher = globToRegExp(effective);
    const entries = localSearchEntries(workspace, path);
    const paths: string[] = [];
    for (const entry of entries) {
      const candidate = effective.includes('/')
        ? entry.relative
        : (entry.relative.split('/').pop() ?? entry.relative);
      if (!matcher.test(candidate)) continue;
      paths.push(entry.relative);
      if (paths.length >= limit) break;
    }
    const truncated = entries.length > MAX_SEARCH_FILES || paths.length >= limit;
    const text = runtime.options.redactor.redact(formatGlob(paths.slice(0, limit), truncated));
    await auditLocal(runtime, context, 'read', searchCommand('glob', input), 'allow', path || '.');
    return localToolResult(
      'glob',
      paths.length > 0 ? `Found ${paths.length} files` : 'No files found',
      text,
      started,
    );
  } catch (error) {
    return localBlockedResult('glob', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localGrep(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('grep', 'No local workspace is active.');
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
  if (!pattern) return localBlockedResult('grep', 'pattern must be a non-empty string');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const include = typeof input.include === 'string' ? input.include.trim() : '';
  const literal = input.literal === true;
  const caseSensitive = input.caseSensitive !== false;
  const limit = searchLimit(input.limit);
  const started = Date.now();
  try {
    const matcher = compileSearchPattern(pattern, literal, caseSensitive);
    const entries = localSearchEntries(workspace, path).slice(0, MAX_SEARCH_FILES);
    const matches: GrepMatch[] = [];
    let skippedSensitive = 0;
    let truncatedFiles = 0;
    const platform = process.platform === 'win32' ? 'windows' : 'linux';
    for (const entry of entries) {
      if (matches.length >= limit) break;
      if (include && !matchGlob(entry.relative, normalizeSearchPattern(include, path))) continue;
      const absolute = workspace.resolve(entry.path);
      if (classifyReadPath(absolute, platform) === 'sensitive') {
        skippedSensitive++;
        continue;
      }
      const file = await workspace.read(entry.path, MAX_SEARCH_BYTES);
      if (file.truncated) truncatedFiles++;
      if (file.content.includes('\u0000')) continue;
      matches.push(...findMatches(entry.relative, file.content, matcher, limit - matches.length));
    }
    const truncated = entries.length >= MAX_SEARCH_FILES || matches.length >= limit;
    const text = runtime.options.redactor.redact(
      formatGrep(matches, { truncated, skippedSensitive, truncatedFiles }),
    );
    await auditLocal(
      runtime,
      context,
      'read',
      searchCommand('grep', input),
      'allow',
      path || '.',
    );
    return localToolResult(
      'grep',
      matches.length > 0 ? `Found ${matches.length} matches` : 'No matches found',
      text,
      started,
    );
  } catch (error) {
    return localBlockedResult('grep', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localRead(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('read_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  if (!path) return localBlockedResult('read_file', 'path must be a non-empty string');
  const lineMode = typeof input.line_offset === 'number' || typeof input.line_limit === 'number';
  if (lineMode && (input.offset !== undefined || input.max_bytes !== undefined)) {
    return localBlockedResult('read_file', 'use either line_offset/line_limit or offset/max_bytes, not both');
  }
  const lineOffset =
    typeof input.line_offset === 'number' && input.line_offset > 0
      ? Math.floor(input.line_offset)
      : 1;
  const lineLimit =
    typeof input.line_limit === 'number' && input.line_limit > 0
      ? Math.min(2_000, Math.floor(input.line_limit))
      : 200;
  const resultLimit = Math.max(
    1_024,
    (runtime.options.config.maxToolResultChars ?? 12_000) - 1_024,
  );
  const requestedBytes =
    typeof input.max_bytes === 'number' && input.max_bytes > 0
      ? Math.min(input.max_bytes, MAX_LOCAL_BYTES)
      : MAX_LOCAL_BYTES;
  const maxBytes = Math.min(requestedBytes, resultLimit);
  const offset =
    typeof input.offset === 'number' && input.offset > 0 ? Math.floor(input.offset) : 0;
  const started = Date.now();
  let approval: CommandApprovalResult | undefined;
  try {
    const absolute = workspace.resolve(path);
    if (classifyReadPath(absolute, process.platform === 'win32' ? 'windows' : 'linux') === 'sensitive') {
      approval = await runtime.options.approvals.approveLocalRead(absolute, context.signal);
      if (!approval.approved) {
        await auditLocal(runtime, context, 'read', `read_file ${path}`, 'deny', path, approval);
        return localBlockedResult('read_file', approval.reason ?? 'Local read denied');
      }
    }
    if (lineMode) {
      const file = await workspace.read(path, MAX_LOCAL_BYTES);
      if (file.content.includes('\u0000')) {
        return localBlockedResult('read_file', `binary files are not supported for local text tools: ${path}`);
      }
      const slice = sliceLines(file.content, lineOffset, lineLimit);
      await auditLocal(runtime, context, 'read', `read_file ${path} lines ${slice.start}-${slice.end}`, 'allow', path, approval);
      const note = file.truncated ? ' (file larger than 1 MiB; only the first 1 MiB was scanned)' : '';
      const next = slice.next ? `; next line ${slice.next}` : '';
      return localToolResult(
        'read_file',
        `Read ${path} lines ${slice.start}-${slice.end} of ${slice.totalLines}${next}${note}`,
        runtime.options.redactor.redact(slice.text || '(no lines in range)'),
        started,
      );
    }
    const file = await workspace.read(path, maxBytes, offset);
    if (file.content.includes('\u0000')) {
      return localBlockedResult('read_file', `binary files are not supported for local text tools: ${path}`);
    }
    const content = runtime.options.redactor.redact(file.content);
    await auditLocal(
      runtime,
      context,
      'read',
      `read_file ${path}`,
      'allow',
      path,
      approval,
    );
    const nextOffset = offset + Buffer.byteLength(file.content, 'utf8');
    return localToolResult(
      'read_file',
      `Read ${path} (${file.size} bytes${offset > 0 ? `, offset ${offset}` : ''}${
        file.truncated ? `, truncated; next offset ${nextOffset}` : ''
      })`,
      content,
      started,
    );
  } catch (error) {
    return localBlockedResult('read_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localWrite(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('write_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const content = typeof input.content === 'string' ? input.content : undefined;
  const mode =
    typeof input.mode === 'number' &&
    Number.isInteger(input.mode) &&
    input.mode >= 0 &&
    input.mode <= 0o777
      ? input.mode
      : undefined;
  if (!path) return localBlockedResult('write_file', 'path must be a non-empty string');
  if (content === undefined) return localBlockedResult('write_file', 'content must be a string');
  if (Buffer.byteLength(content, 'utf8') > MAX_LOCAL_BYTES) {
    return localBlockedResult('write_file', 'content exceeds the 1 MiB local write limit');
  }
  const started = Date.now();
  try {
    const backend = new WorkspaceFileBackend(workspace);
    const previous = await backend.snapshot(path);
    const writeMode = mode ?? previous.mode;
    const preview = localWritePreview(path, previous.content, content);
    const outcome = await executeFileWrite(backend, {
      tool: 'write_file',
      path,
      content,
      mode: writeMode,
      previous,
      preview,
      approve: () =>
        runtime.options.approvals.approveLocalWrite(
          workspace.resolve(path),
          preview.diff,
          context.signal,
        ),
      onDenied: async (approval) => {
        await auditLocal(runtime, context, 'write', `write_file ${path}`, 'deny', path, approval);
      },
      onWritten: async (written, approval) => {
        await auditLocal(
          runtime,
          context,
          'write',
          `write_file ${path} (${written.size} bytes)`,
          'allow',
          path,
          approval,
        );
      },
    });
    if (!outcome.approved) {
      return localBlockedResult('write_file', outcome.approval.reason ?? 'Local write denied');
    }
    return {
      ...localToolResult('write_file', `Wrote ${outcome.written.size} bytes to ${path}`, '', started),
      data: {
        path: workspace.relative(workspace.resolve(path)),
        size: outcome.written.size,
        mode: writeMode,
        ...(outcome.written.backupPath ? { backupPath: outcome.written.backupPath } : {}),
      },
    };
  } catch (error) {
    return localBlockedResult('write_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localEdit(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('edit_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const oldText = typeof input.old_text === 'string' ? input.old_text : undefined;
  const newText = typeof input.new_text === 'string' ? input.new_text : undefined;
  const replaceAll = input.replace_all === true;
  if (!path) return localBlockedResult('edit_file', 'path must be a non-empty string');
  if (!oldText) return localBlockedResult('edit_file', 'old_text must be a non-empty string');
  if (newText === undefined) return localBlockedResult('edit_file', 'new_text must be a string');
  const started = Date.now();
  try {
    const backend = new WorkspaceFileBackend(workspace);
    const previous = await backend.snapshot(path);
    if (!previous.exists) return localBlockedResult('edit_file', `file ${path} does not exist`);
    const applied = applyTextEdit(previous.content, oldText, newText, replaceAll);
    if (!applied.ok) return localBlockedResult('edit_file', applied.error);
    const preview = localWritePreview(path, previous.content, applied.content);
    const outcome = await executeFileWrite(backend, {
      tool: 'edit_file',
      path,
      content: applied.content,
      mode: previous.mode,
      previous,
      preview,
      approve: () =>
        runtime.options.approvals.approveLocalWrite(
          workspace.resolve(path),
          preview.diff,
          context.signal,
        ),
      onDenied: async (approval) => {
        await auditLocal(runtime, context, 'write', `edit_file ${path}`, 'deny', path, approval);
      },
      onWritten: async (written, approval) => {
        await auditLocal(
          runtime,
          context,
          'write',
          `edit_file ${path} (${written.size} bytes)`,
          'allow',
          path,
          approval,
        );
      },
    });
    if (!outcome.approved) {
      return localBlockedResult('edit_file', outcome.approval.reason ?? 'Local edit denied');
    }
    return localToolResult('edit_file', `Edited ${path}${replaceAll ? ' (all occurrences)' : ''}`, '', started);
  } catch (error) {
    return localBlockedResult('edit_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function localMultiEdit(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('multi_edit', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const edits = Array.isArray(input.edits) ? (input.edits as FileEdit[]) : [];
  if (!path) return localBlockedResult('multi_edit', 'path must be a non-empty string');
  if (edits.length === 0) return localBlockedResult('multi_edit', 'edits must be a non-empty array');
  const started = Date.now();
  try {
    const backend = new WorkspaceFileBackend(workspace);
    const previous = await backend.snapshot(path);
    if (!previous.exists) return localBlockedResult('multi_edit', `file ${path} does not exist`);
    const applied = applyEdits(previous.content, edits);
    if (!applied.ok) return localBlockedResult('multi_edit', applied.error);
    if (applied.content === previous.content) {
      return localBlockedResult('multi_edit', 'the edits made no changes');
    }
    const preview = localWritePreview(path, previous.content, applied.content);
    const outcome = await executeFileWrite(backend, {
      tool: 'multi_edit',
      path,
      content: applied.content,
      mode: previous.mode,
      previous,
      preview,
      approve: () =>
        runtime.options.approvals.approveLocalWrite(
          workspace.resolve(path),
          preview.diff,
          context.signal,
        ),
      onDenied: async (approval) => {
        await auditLocal(runtime, context, 'write', `multi_edit ${path}`, 'deny', path, approval);
      },
      onWritten: async (written, approval) => {
        await auditLocal(
          runtime,
          context,
          'write',
          `multi_edit ${path} (${edits.length} edits, ${written.size} bytes)`,
          'allow',
          path,
          approval,
        );
      },
    });
    if (!outcome.approved) {
      return localBlockedResult('multi_edit', outcome.approval.reason ?? 'Local edit denied');
    }
    return localToolResult('multi_edit', `Edited ${path} (${edits.length} edits)`, '', started);
  } catch (error) {
    return localBlockedResult('multi_edit', runtime.options.redactor.redact((error as Error).message));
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
    return { exists: true, size: file.size, mode: file.mode ?? 0o644, hash: hashContent(file.content) };
  } catch (error) {
    if (/no such file|not found/i.test((error as Error).message)) {
      return { exists: false, size: 0, mode: 0o644, hash: hashContent('') };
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
  if (!workspace) return localBlockedResult('upload_file', 'No local workspace is active.');
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    return runtime.blockedResult('upload_file', validation.blocked, `BLOCKED: target outside the task: ${validation.blocked.join(', ')}`);
  }
  const localPath = typeof input.local_path === 'string' ? input.local_path.trim() : '';
  const remotePath = typeof input.remote_path === 'string' ? input.remote_path.trim() : '';
  if (!localPath) return localBlockedResult('upload_file', 'local_path must be a non-empty string');
  if (!remotePath) return localBlockedResult('upload_file', 'remote_path must be a non-empty string');
  const started = Date.now();
  try {
    const file = await workspace.readText(localPath, MAX_LOCAL_BYTES);
    const connected = validation.hosts.filter(
      (host) => runtime.options.sessions.status(host) === 'connected',
    );
    if (connected.length === 0) {
      return runtime.blockedResult('upload_file', validation.hosts, 'No connected hosts.');
    }
    const unsupported = connected
      .map((host) => runtime.options.targets.profile(host))
      .find((profile) => !profile.supportsSftp);
    if (unsupported) {
      return runtime.blockedResult(
        'upload_file',
        connected,
        `Target profile ${profileLabel(unsupported)} has no SFTP file access.`,
      );
    }
    const localHash = hashContent(file.content);
    const platforms = connected.map((host) => runtime.options.targets.profile(host));
    const critical = platforms.find(
      (profile) => classifyWritePath(remotePath, profile.platform) === 'critical',
    );
    const approval = await runtime.options.approvals.approveTransfer(
      'upload',
      localPath,
      remotePath,
      connected,
      file.size,
      localHash,
      file.content.length <= 20_000 ? file.content : undefined,
      context.signal,
      (critical ?? platforms[0]!).platform,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'upload', `upload_file ${localPath} -> ${remotePath}`, 'deny', localPath, approval, 'transfer');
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
          await runtime.writeAudit(
            toolAuditEntry(context, runtime.options.redactor, runtime.options.cwd, {
              host,
              command: `upload_file ${localPath} -> ${remotePath}`,
              risk: 'modifying',
              approvalSource: approval.source,
              exitCode: 0,
              durationMs: Date.now() - started,
              action: 'upload',
              scope: 'transfer',
              decision: 'allow',
              path: remotePath,
              ...(approval.rule ? { policyRule: approval.rule } : {}),
              ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
            }),
          );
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
    return localBlockedResult('upload_file', runtime.options.redactor.redact((error as Error).message));
  }
}

export async function downloadFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('download_file', 'No local workspace is active.');
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    return runtime.blockedResult('download_file', validation.blocked, `BLOCKED: target outside the task: ${validation.blocked.join(', ')}`);
  }
  const remotePath = typeof input.remote_path === 'string' ? input.remote_path.trim() : '';
  const localPath = typeof input.local_path === 'string' ? input.local_path.trim() : '';
  if (!remotePath) return localBlockedResult('download_file', 'remote_path must be a non-empty string');
  if (!localPath) return localBlockedResult('download_file', 'local_path must be a non-empty string');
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
    const profile = runtime.options.targets.profile(host);
    if (!profile.supportsSftp) {
      return runtime.blockedResult(
        'download_file',
        [host],
        `Target profile ${profileLabel(profile)} has no SFTP file access.`,
      );
    }
    const file = await runtime.options.sessions.readFile(
      host,
      remotePath,
      MAX_LOCAL_BYTES,
      runtime.options.config.commandTimeoutMs,
    );
    if (file.truncated) {
      return localBlockedResult('download_file', `remote file is larger than ${MAX_LOCAL_BYTES} bytes`);
    }
    if (file.content.includes('\u0000')) {
      return localBlockedResult('download_file', 'binary downloads are not supported yet');
    }
    const contentHash = hashContent(file.content);
    let previous: { exists: boolean; hash: string };
    try {
      const existing = await workspace.readText(localPath, MAX_LOCAL_BYTES);
      previous = { exists: true, hash: existing.hash };
    } catch (error) {
      const message = (error as Error).message;
      if (!/no such file|not found|ENOENT/i.test(message)) {
        return localBlockedResult(
          'download_file',
          runtime.options.redactor.redact(`local destination cannot be replaced safely: ${message}`),
        );
      }
      previous = { exists: false, hash: hashContent('') };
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
      runtime.options.targets.profile(host).platform,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'download', `download_file ${remotePath} -> ${localPath}`, 'deny', localPath, approval, 'transfer', host);
      return runtime.blockedResult('download_file', validation.hosts, approval.reason ?? 'Download denied');
    }
    const written = await workspace.writeAtomic(localPath, file.content, { expected: previous });
    await runtime.writeAudit(
      toolAuditEntry(context, runtime.options.redactor, runtime.options.cwd, {
        host,
        command: `download_file ${remotePath} -> ${localPath}`,
        risk: 'read-only',
        approvalSource: approval.source,
        exitCode: 0,
        durationMs: Date.now() - started,
        action: 'download',
        scope: 'transfer',
        decision: 'allow',
        path: localPath,
        ...(approval.rule ? { policyRule: approval.rule } : {}),
        ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
      }),
    );
    return {
      ...localToolResult(
        'download_file',
        `Downloaded ${remotePath} from ${host} to ${localPath} (${written.size} bytes)`,
        `path: ${written.path}\nsize: ${written.size} bytes\nsha256: ${contentHash}`,
        started,
      ),
      data: { localPath, remotePath, host, size: written.size, hash: contentHash },
    };
  } catch (error) {
    return localBlockedResult('download_file', runtime.options.redactor.redact((error as Error).message));
  }
}

interface LocalProcessOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  truncated: boolean;
}

/** Run one local shell command in the workspace with timeout and tree kill. */
function runLocalProcess(
  command: string,
  cwd: string,
  timeoutMs: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<LocalProcessOutcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    const cap = Math.max(1_024, maxBytes);
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: (error as Error).message,
        timedOut: false,
        cancelled: false,
        durationMs: 0,
        truncated: false,
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let stopped = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let forceTimer: NodeJS.Timeout | undefined;

    const kill = (signalName: NodeJS.Signals): void => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } catch {
          // The process may have exited between the check and the kill.
        }
        child.kill();
        return;
      }
      try {
        process.kill(-child.pid, signalName);
      } catch {
        try {
          child.kill(signalName);
        } catch {
          // Already gone.
        }
      }
    };

    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      kill('SIGTERM');
      forceTimer = setTimeout(() => kill('SIGKILL'), 1_500);
      forceTimer.unref?.();
    };

    const append = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      const current = stream === 'stdout' ? stdout : stderr;
      if (Buffer.byteLength(current, 'utf8') >= cap) {
        truncated = true;
        return;
      }
      const remaining = cap - Buffer.byteLength(current, 'utf8');
      const slice = Buffer.from(text, 'utf8').subarray(0, remaining).toString('utf8');
      if (slice.length < text.length) truncated = true;
      if (stream === 'stdout') stdout += slice;
      else stderr += slice;
    };

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceTimer) clearTimeout(forceTimer);
      signal.removeEventListener('abort', onAbort);
      resolve({
        exitCode,
        stdout,
        stderr,
        timedOut,
        cancelled,
        durationMs: Date.now() - started,
        truncated,
      });
    };

    const onAbort = (): void => {
      cancelled = true;
      stop();
    };

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));
    child.once('error', (error) => {
      stderr += error.message;
      finish(null);
    });
    child.once('close', (code) => finish(code));

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    timeoutTimer.unref?.();

    if (signal.aborted) {
      cancelled = true;
      stop();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Delete one workspace entry after approval; it moves to .opsh/trash. */
export async function deleteLocal(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('delete_file', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const recursive = input.recursive === true;
  if (!path) return localBlockedResult('delete_file', 'path must be a non-empty string');
  const started = Date.now();
  try {
    const absolute = workspace.resolve(path);
    const approval = await runtime.options.approvals.approveLocalDelete(
      absolute,
      `Path: ${path}\nRecursive: ${recursive ? 'yes' : 'no'}\nThe entry is moved to .opsh/trash after approval.`,
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'delete', `delete_file ${path}`, 'deny', path, approval);
      return localBlockedResult('delete_file', approval.reason ?? 'Delete denied');
    }
    const removed = await workspace.remove(path, { recursive });
    await auditLocal(
      runtime,
      context,
      'delete',
      `delete_file ${path} (${removed.type})`,
      'allow',
      path,
      approval,
    );
    return {
      ...localToolResult(
        'delete_file',
        `Deleted ${path} (${removed.type}); moved to ${removed.trashPath}`,
        '',
        started,
      ),
      data: removed,
    };
  } catch (error) {
    return localBlockedResult('delete_file', runtime.options.redactor.redact((error as Error).message));
  }
}

/** Move or rename one workspace entry after approval. */
export async function moveLocal(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('move_file', 'No local workspace is active.');
  const from = typeof input.from === 'string' ? input.from.trim() : '';
  const to = typeof input.to === 'string' ? input.to.trim() : '';
  if (!from) return localBlockedResult('move_file', 'from must be a non-empty string');
  if (!to) return localBlockedResult('move_file', 'to must be a non-empty string');
  const started = Date.now();
  try {
    const approval = await runtime.options.approvals.approveLocalMove(
      workspace.resolve(from),
      workspace.resolve(to),
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'move', `move_file ${from} -> ${to}`, 'deny', from, approval);
      return localBlockedResult('move_file', approval.reason ?? 'Move denied');
    }
    const moved = await workspace.move(from, to);
    await auditLocal(
      runtime,
      context,
      'move',
      `move_file ${from} -> ${to}`,
      'allow',
      from,
      approval,
    );
    return {
      ...localToolResult('move_file', `Moved ${from} to ${to}`, '', started),
      data: moved,
    };
  } catch (error) {
    return localBlockedResult('move_file', runtime.options.redactor.redact((error as Error).message));
  }
}

/** Create one workspace directory after approval. */
export async function mkdirLocal(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('mkdir', 'No local workspace is active.');
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const recursive = input.recursive !== false;
  if (!path) return localBlockedResult('mkdir', 'path must be a non-empty string');
  const started = Date.now();
  try {
    const approval = await runtime.options.approvals.approveLocalMkdir(
      workspace.resolve(path),
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(runtime, context, 'mkdir', `mkdir ${path}`, 'deny', path, approval);
      return localBlockedResult('mkdir', approval.reason ?? 'mkdir denied');
    }
    const created = await workspace.mkdir(path, { recursive });
    await auditLocal(runtime, context, 'mkdir', `mkdir ${path}`, 'allow', path, approval);
    return {
      ...localToolResult('mkdir', `Created directory ${created.path}`, '', started),
      data: created,
    };
  } catch (error) {
    return localBlockedResult('mkdir', runtime.options.redactor.redact((error as Error).message));
  }
}

/** Run one shell command locally, after explicit approval, with timeout/kill. */
export async function runLocalCommand(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const workspace = workspaceOf(context);
  if (!workspace) return localBlockedResult('run_command', 'No local workspace is active.');
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  if (!command) return localBlockedResult('run_command', 'command must be a non-empty string');
  if (input.sudo === true) {
    return localBlockedResult('run_command', 'sudo is only supported for remote hosts.');
  }
  const requestedTimeout =
    typeof input.timeout === 'number' && input.timeout > 0
      ? input.timeout * 1000
      : runtime.options.config.commandTimeoutMs;
  const timeoutMs = Math.max(
    1_000,
    Math.min(requestedTimeout, Math.max(runtime.options.config.commandTimeoutMs, 1_000) * 5),
  );
  const risk = runtime.options.classifier.classify(command);
  try {
    const approval = await runtime.options.approvals.approveLocalExec(
      command,
      workspace.root,
      risk.level,
      context.signal,
    );
    if (!approval.approved) {
      await auditLocal(
        runtime,
        context,
        'exec',
        `run_command ${command}`,
        'deny',
        workspace.relative(workspace.root),
        approval,
        'local',
        'local',
        risk.level,
      );
      return localBlockedResult('run_command', approval.reason ?? 'Local command denied');
    }
    const outcome = await runLocalProcess(
      command,
      workspace.root,
      timeoutMs,
      runtime.options.config.maxCaptureBytes ?? MAX_LOCAL_BYTES,
      context.signal,
    );
    await auditLocal(
      runtime,
      context,
      'exec',
      `run_command ${command}`,
      'allow',
      workspace.relative(workspace.root),
      approval,
      'local',
      'local',
      risk.level,
    );
    const ok = outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled;
    const summary = outcome.timedOut
      ? `Local command timed out after ${timeoutMs} ms`
      : outcome.cancelled
        ? 'Local command cancelled'
        : ok
          ? `Local command exited 0 in ${outcome.durationMs} ms`
          : `Local command exited ${outcome.exitCode ?? 'without a status'}`;
    const redactedStdout = runtime.options.redactor.redact(outcome.stdout);
    const redactedStderr = runtime.options.redactor.redact(outcome.stderr);
    const outputId = await persistOutput(runtime, {
      taskId: context.taskId,
      host: 'local',
      command,
      stdout: redactedStdout,
      stderr: redactedStderr,
      truncated: outcome.truncated,
    });
    const result: ToolHostResult = {
      host: 'local',
      status: outcome.timedOut
        ? 'timeout'
        : ok
          ? 'ok'
          : 'failed',
      exitCode: outcome.exitCode,
      durationMs: outcome.durationMs,
      stdout: redactedStdout,
      stderr: redactedStderr,
      truncated: outcome.truncated,
      ...(outputId ? { outputId } : {}),
      ...(outcome.timedOut ? { error: 'timed out' } : {}),
    };
    return {
      tool: 'run_command',
      ok,
      summary,
      results: [result],
    };
  } catch (error) {
    return localBlockedResult('run_command', runtime.options.redactor.redact((error as Error).message));
  }
}
