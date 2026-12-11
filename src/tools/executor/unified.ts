import type { ExecResult, RemoteDirectoryEntry } from '../../core/types.js';
import { profileLabel } from '../../core/profile.js';
import type { ToolContext, ToolResult } from './types.js';
import type { ToolRuntime } from './runtime.js';
import { runCommand as runRemoteCommand } from './commands.js';
import { editFile as editRemoteFile, readFile as readRemoteFile, writeFile as writeRemoteFile } from './files.js';
import {
  deleteLocal,
  localEdit,
  localList,
  localRead,
  localWrite,
  mkdirLocal,
  moveLocal,
  runLocalCommand,
} from './local.js';

type Scope = 'local' | 'remote';

interface ScopeResolution {
  scope: Scope;
  hosts: string[];
}

/**
 * Resolve the unified operation scope. `scope` is explicit for local work; an
 * omitted scope with hosts is accepted as remote for compatibility with older
 * model calls. In a local-only task, an omitted scope can only mean the
 * workspace, so it is inferred rather than failing the call.
 */
function resolveScope(
  input: Record<string, unknown>,
  context: ToolContext,
): ScopeResolution | { error: string } {
  const raw = input.scope;
  if (raw !== undefined && raw !== 'local' && raw !== 'remote') {
    return { error: 'scope must be "local" or "remote"' };
  }
  const hosts = Array.isArray(input.hosts)
    ? input.hosts.filter((host): host is string => typeof host === 'string' && host.trim().length > 0)
    : [];
  if (raw === 'local') {
    if (hosts.length > 0) return { error: 'hosts is not valid with scope "local"' };
    return { scope: 'local', hosts: [] };
  }
  if (raw === 'remote') {
    if (hosts.length === 0) {
      return {
        error:
          context.workspace && context.targetHosts.length === 0
            ? 'No remote hosts are selected; use scope "local" for the workspace.'
            : 'hosts is required when scope is "remote"',
      };
    }
    return { scope: 'remote', hosts };
  }
  if (hosts.length > 0) return { scope: 'remote', hosts };
  if (context.workspace && context.targetHosts.length === 0) return { scope: 'local', hosts: [] };
  return { error: 'scope is required; use "local" for workspace files or "remote" with hosts' };
}

function retag(result: ToolResult, tool: string, summary?: string): ToolResult {
  return { ...result, tool, ...(summary !== undefined ? { summary } : {}) };
}

/** Emit the same live tool events for local work that remote handlers emit. */
async function localTool(
  runtime: ToolRuntime,
  tool: string,
  summary: string,
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  runtime.emit({ type: 'tool-start', name: tool, summary, hosts: ['local'] });
  const result = await run();
  runtime.emit({ type: 'tool-result', name: tool, result });
  return retag(result, tool);
}

function scopedError(runtime: ToolRuntime, tool: string, reason: string): ToolResult {
  return runtime.blockedResult(tool, [], reason);
}

function pathOf(input: Record<string, unknown>): string {
  return typeof input.path === 'string' ? input.path.trim() : '';
}

function sftpTimeout(runtime: ToolRuntime, input: Record<string, unknown>): number {
  const requested =
    typeof input.timeout === 'number' && input.timeout > 0
      ? input.timeout * 1000
      : runtime.options.config.commandTimeoutMs;
  return Math.max(
    1000,
    Math.min(requested, Math.max(runtime.options.config.commandTimeoutMs, 1000) * 5),
  );
}

function succeeded(stdout: string, started: number): ExecResult {
  return {
    exitCode: 0,
    stdout,
    stderr: '',
    durationMs: Date.now() - started,
    timedOut: false,
    remoteKilled: false,
  };
}

/** Vendor profiles have no SFTP; file tools fail closed rather than fall back to a shell. */
function unsupportedSftp(runtime: ToolRuntime, hosts: string[]) {
  return hosts
    .map((host) => runtime.options.targets.profile(host))
    .find((profile) => !profile.supportsSftp);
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
export function formatDirectoryEntries(entries: RemoteDirectoryEntry[]): string {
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
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'list_files', scope.error);
  const path = pathOf(input);
  if (scope.scope === 'local') {
    return localTool(runtime, 'list_files', path || '.', () =>
      localList(runtime, { path }, context),
    );
  }
  const target = path || '.';
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'list_files', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  const sessions = runtime.options.sessions;
  if (!sessions.listDirectory) {
    return scopedError(runtime, 'list_files', 'This transport does not support SFTP directory listing.');
  }
  const timeoutMs = sftpTimeout(runtime, input);
  const result = await runRemoteCommand(
    runtime,
    { hosts: scope.hosts, command: `list ${target}` },
    context,
    {
      name: 'list_files',
      action: 'read',
      capabilities: ['read'],
      risk: 'read-only',
      reason: `Lists ${target} over SFTP.`,
      execute: async (host) => {
        const started = Date.now();
        const entries = await sessions.listDirectory!(host, target, timeoutMs);
        return succeeded(formatDirectoryEntries(entries), started);
      },
    },
  );
  return retag(result, 'list_files', `Listed ${target} on ${scope.hosts.length} host(s)`);
}

export async function readFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'read_file', scope.error);
  if (scope.scope === 'local') {
    return localTool(runtime, 'read_file', `read ${pathOf(input)}`, () =>
      localRead(runtime, input, context),
    );
  }
  return retag(
    await readRemoteFile(runtime, { ...input, hosts: scope.hosts }, context),
    'read_file',
  );
}

export async function writeFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'write_file', scope.error);
  if (scope.scope === 'local') {
    return localTool(runtime, 'write_file', `write ${pathOf(input)}`, () =>
      localWrite(runtime, input, context),
    );
  }
  return retag(
    await writeRemoteFile(runtime, { ...input, hosts: scope.hosts }, context),
    'write_file',
  );
}

export async function editFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'edit_file', scope.error);
  if (scope.scope === 'local') {
    return localTool(runtime, 'edit_file', `edit ${pathOf(input)}`, () =>
      localEdit(runtime, input, context),
    );
  }
  return retag(
    await editRemoteFile(runtime, { ...input, hosts: scope.hosts }, context),
    'edit_file',
  );
}

export async function deleteFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'delete_file', scope.error);
  const path = pathOf(input);
  if (!path) return scopedError(runtime, 'delete_file', 'path must be a non-empty string');
  const recursive = input.recursive === true;
  if (scope.scope === 'local') {
    return localTool(runtime, 'delete_file', path, () =>
      deleteLocal(runtime, { path, recursive }, context),
    );
  }
  const sessions = runtime.options.sessions;
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'delete_file', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  if (!sessions.deletePath) {
    return scopedError(runtime, 'delete_file', 'This transport does not support SFTP deletion.');
  }
  const timeoutMs = sftpTimeout(runtime, input);
  const result = await runRemoteCommand(
    runtime,
    { hosts: scope.hosts, command: `delete ${path}` },
    context,
    {
      name: 'delete_file',
      action: 'delete',
      capabilities: ['delete'],
      risk: 'destructive',
      reason: 'Deletes a file or directory on the target.',
      execute: async (host) => {
        const started = Date.now();
        await sessions.deletePath!(host, path, recursive, timeoutMs);
        return succeeded(`Deleted ${path}${recursive ? ' (recursive)' : ''}`, started);
      },
    },
  );
  return retag(
    result,
    'delete_file',
    result.ok ? `Deleted ${path}` : `Delete failed for ${path}`,
  );
}

export async function moveFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'move_file', scope.error);
  const from = typeof input.from === 'string' ? input.from.trim() : '';
  const to = typeof input.to === 'string' ? input.to.trim() : '';
  if (!from) return scopedError(runtime, 'move_file', 'from must be a non-empty string');
  if (!to) return scopedError(runtime, 'move_file', 'to must be a non-empty string');
  if (scope.scope === 'local') {
    return localTool(runtime, 'move_file', `${from} -> ${to}`, () =>
      moveLocal(runtime, { from, to }, context),
    );
  }
  const sessions = runtime.options.sessions;
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'move_file', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  if (!sessions.movePath) {
    return scopedError(runtime, 'move_file', 'This transport does not support SFTP moves.');
  }
  const timeoutMs = sftpTimeout(runtime, input);
  const result = await runRemoteCommand(
    runtime,
    { hosts: scope.hosts, command: `move ${from} -> ${to}` },
    context,
    {
      name: 'move_file',
      action: 'move',
      capabilities: ['write'],
      risk: 'modifying',
      reason: 'Moves or renames a file or directory on the target.',
      execute: async (host) => {
        const started = Date.now();
        await sessions.movePath!(host, from, to, timeoutMs);
        return succeeded(`Moved ${from} to ${to}`, started);
      },
    },
  );
  return retag(
    result,
    'move_file',
    result.ok ? `Moved ${from} to ${to}` : `Move failed for ${from}`,
  );
}

export async function mkdir(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'mkdir', scope.error);
  const path = pathOf(input);
  if (!path) return scopedError(runtime, 'mkdir', 'path must be a non-empty string');
  const recursive = input.recursive !== false;
  if (scope.scope === 'local') {
    return localTool(runtime, 'mkdir', path, () =>
      mkdirLocal(runtime, { path, recursive }, context),
    );
  }
  const sessions = runtime.options.sessions;
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'mkdir', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  if (!sessions.makeDirectory) {
    return scopedError(runtime, 'mkdir', 'This transport does not support SFTP directory creation.');
  }
  const timeoutMs = sftpTimeout(runtime, input);
  const result = await runRemoteCommand(
    runtime,
    { hosts: scope.hosts, command: `mkdir ${path}` },
    context,
    {
      name: 'mkdir',
      action: 'mkdir',
      capabilities: ['write'],
      risk: 'modifying',
      reason: 'Creates a directory on the target.',
      execute: async (host) => {
        const started = Date.now();
        await sessions.makeDirectory!(host, path, recursive, timeoutMs);
        return succeeded(`Created directory ${path}`, started);
      },
    },
  );
  return retag(
    result,
    'mkdir',
    result.ok ? `Created directory ${path}` : `mkdir failed for ${path}`,
  );
}

export async function runCommand(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'run_command', scope.error);
  if (scope.scope === 'local') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    return localTool(runtime, 'run_command', command, () =>
      runLocalCommand(runtime, input, context),
    );
  }
  return runRemoteCommand(runtime, { ...input, hosts: scope.hosts }, context);
}
