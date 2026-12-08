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
 * model calls. Local work without a scope is never inferred.
 */
function resolveScope(input: Record<string, unknown>): ScopeResolution | { error: string } {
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
  if (hosts.length === 0) {
    return { error: 'hosts is required when scope is "remote"' };
  }
  return { scope: 'remote', hosts };
}

/** POSIX shell quoting for the remote wrappers below. */
function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function retag(result: ToolResult, tool: string, summary?: string): ToolResult {
  return { ...result, tool, ...(summary !== undefined ? { summary } : {}) };
}

function scopedError(runtime: ToolRuntime, tool: string, reason: string): ToolResult {
  return runtime.blockedResult(tool, [], reason);
}

function pathOf(input: Record<string, unknown>): string {
  return typeof input.path === 'string' ? input.path.trim() : '';
}

export async function listFiles(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'list_files', scope.error);
  const path = pathOf(input);
  if (scope.scope === 'local') {
    return retag(await localList(runtime, { path }, context), 'list_files');
  }
  const target = path || '.';
  const result = await runRemoteCommand(
    runtime,
    {
      hosts: scope.hosts,
      command: `ls -la -- ${quote(target)}`,
      ...(typeof input.timeout === 'number' ? { timeout: input.timeout } : {}),
    },
    context,
    { name: 'list_files', action: 'read', capabilities: ['read'], risk: 'read-only' },
  );
  return retag(result, 'list_files', `Listed ${target} on ${scope.hosts.length} host(s)`);
}

export async function readFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'read_file', scope.error);
  if (scope.scope === 'local') {
    return retag(await localRead(runtime, input, context), 'read_file');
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
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'write_file', scope.error);
  if (scope.scope === 'local') {
    return retag(await localWrite(runtime, input, context), 'write_file');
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
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'edit_file', scope.error);
  if (scope.scope === 'local') {
    return retag(await localEdit(runtime, input, context), 'edit_file');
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
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'delete_file', scope.error);
  const path = pathOf(input);
  if (!path) return scopedError(runtime, 'delete_file', 'path must be a non-empty string');
  const recursive = input.recursive === true;
  if (scope.scope === 'local') {
    return retag(
      await deleteLocal(runtime, { path, recursive }, context),
      'delete_file',
    );
  }
  const result = await runRemoteCommand(
    runtime,
    {
      hosts: scope.hosts,
      command: `rm ${recursive ? '-rf' : '-f'} -- ${quote(path)}`,
      ...(typeof input.timeout === 'number' ? { timeout: input.timeout } : {}),
    },
    context,
    { name: 'delete_file', action: 'delete', capabilities: ['delete'], risk: 'destructive', reason: 'Deletes a file or directory on the target.' },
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
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'move_file', scope.error);
  const from = typeof input.from === 'string' ? input.from.trim() : '';
  const to = typeof input.to === 'string' ? input.to.trim() : '';
  if (!from) return scopedError(runtime, 'move_file', 'from must be a non-empty string');
  if (!to) return scopedError(runtime, 'move_file', 'to must be a non-empty string');
  if (scope.scope === 'local') {
    return retag(await moveLocal(runtime, { from, to }, context), 'move_file');
  }
  const result = await runRemoteCommand(
    runtime,
    {
      hosts: scope.hosts,
      command: `mv -- ${quote(from)} ${quote(to)}`,
      ...(typeof input.timeout === 'number' ? { timeout: input.timeout } : {}),
    },
    context,
    { name: 'move_file', action: 'move', capabilities: ['write'], risk: 'modifying', reason: 'Moves or renames a file or directory on the target.' },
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
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'mkdir', scope.error);
  const path = pathOf(input);
  if (!path) return scopedError(runtime, 'mkdir', 'path must be a non-empty string');
  const recursive = input.recursive !== false;
  if (scope.scope === 'local') {
    return retag(await mkdirLocal(runtime, { path, recursive }, context), 'mkdir');
  }
  const result = await runRemoteCommand(
    runtime,
    {
      hosts: scope.hosts,
      command: `mkdir${recursive ? ' -p' : ''} -- ${quote(path)}`,
      ...(typeof input.timeout === 'number' ? { timeout: input.timeout } : {}),
    },
    context,
    { name: 'mkdir', action: 'mkdir', capabilities: ['write'], risk: 'modifying', reason: 'Creates a directory on the target.' },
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
  const scope = resolveScope(input);
  if ('error' in scope) return scopedError(runtime, 'run_command', scope.error);
  if (scope.scope === 'local') {
    return runLocalCommand(runtime, input, context);
  }
  return runRemoteCommand(runtime, { ...input, hosts: scope.hosts }, context);
}
