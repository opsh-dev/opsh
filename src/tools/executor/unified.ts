import type { RiskLevel } from '../../config/types.js';
import type { Capability, ExecResult, RemoteDirectoryEntry } from '../../core/types.js';
import { profileLabel } from '../../core/profile.js';
import { classifyWritePath } from '../../safety/paths.js';
import type { ToolContext, ToolResult } from './types.js';
import type { ToolRuntime } from './runtime.js';
import { runCommand as runRemoteCommand } from './commands.js';
import {
  editFile as editRemoteFile,
  multiEditFile,
  readFile as readRemoteFile,
  writeFile as writeRemoteFile,
} from './files.js';
import {
  deleteLocal,
  localEdit,
  localGlob,
  localGrep,
  localList,
  localMultiEdit,
  localRead,
  localWrite,
  mkdirLocal,
  moveLocal,
  runLocalCommand,
} from './local.js';
import { remoteSearch, searchCommand } from './search.js';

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
export function resolveScope(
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

function retag(result: ToolResult, tool: string): ToolResult {
  return { ...result, tool };
}

/** Backends only run the work; the agent layer owns the tool lifecycle events. */
async function runTool(tool: string, run: () => Promise<ToolResult>): Promise<ToolResult> {
  const result = await run();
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

/** Risk and capabilities of a remote path change, matching `write_file` on critical paths. */
function pathChangeRisk(
  runtime: ToolRuntime,
  hosts: string[],
  paths: string[],
  base: 'write' | 'delete',
): { risk: RiskLevel; capabilities: Capability[]; critical: boolean } {
  const critical = hosts.some((host) => {
    const { platform } = runtime.options.targets.profile(host);
    return paths.some((path) => classifyWritePath(path, platform) === 'critical');
  });
  return {
    risk: critical || base === 'delete' ? 'destructive' : 'modifying',
    capabilities: critical ? [base, 'fs.write.critical'] : [base],
    critical,
  };
}

const CRITICAL_PATH_REASON =
  'The path is system configuration, a boot file, an account database, or an executable.';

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
  const target = path || '.';
  if (scope.scope === 'local') {
    return runTool('list_files', () =>
      localList(runtime, { path }, context),
    );
  }
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'list_files', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  const sessions = runtime.options.sessions;
  if (!sessions.listDirectory) {
    return scopedError(runtime, 'list_files', 'This transport does not support SFTP directory listing.');
  }
  const timeoutMs = sftpTimeout(runtime, input);
  return runTool('list_files', async () => {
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
    return { ...result, summary: `Listed ${target} on ${scope.hosts.length} host(s)` };
  });
}

export async function glob(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'glob', scope.error);
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
  if (!pattern) return scopedError(runtime, 'glob', 'pattern must be a non-empty string');
  const command = searchCommand('glob', input);
  if (scope.scope === 'local') {
    return runTool('glob', () =>
      localGlob(runtime, input, context),
    );
  }
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'glob', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  if (!runtime.options.sessions.listDirectory) {
    return scopedError(runtime, 'glob', 'This transport does not support SFTP directory listing.');
  }
  return runTool('glob', () =>
    remoteSearch(runtime, input, context, scope.hosts, 'glob', command),
  );
}

export async function grep(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'grep', scope.error);
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
  if (!pattern) return scopedError(runtime, 'grep', 'pattern must be a non-empty string');
  const command = searchCommand('grep', input);
  if (scope.scope === 'local') {
    return runTool('grep', () =>
      localGrep(runtime, input, context),
    );
  }
  const unsupported = unsupportedSftp(runtime, scope.hosts);
  if (unsupported) {
    return scopedError(runtime, 'grep', `Target profile ${profileLabel(unsupported)} has no SFTP file access.`);
  }
  if (!runtime.options.sessions.listDirectory) {
    return scopedError(runtime, 'grep', 'This transport does not support SFTP directory listing.');
  }
  return runTool('grep', () =>
    remoteSearch(runtime, input, context, scope.hosts, 'grep', command),
  );
}

export async function readFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'read_file', scope.error);
  if (scope.scope === 'local') {
    return runTool('read_file', () =>
      localRead(runtime, input, context),
    );
  }
  return runTool('read_file', () =>
    readRemoteFile(runtime, { ...input, hosts: scope.hosts }, context),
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
    return runTool('write_file', () =>
      localWrite(runtime, input, context),
    );
  }
  return runTool('write_file', () =>
    writeRemoteFile(runtime, { ...input, hosts: scope.hosts }, context),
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
    return runTool('edit_file', () =>
      localEdit(runtime, input, context),
    );
  }
  return runTool('edit_file', () =>
    editRemoteFile(runtime, { ...input, hosts: scope.hosts }, context),
  );
}

export async function multiEdit(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'multi_edit', scope.error);
  if (scope.scope === 'local') {
    return runTool('multi_edit', () =>
      localMultiEdit(runtime, input, context),
    );
  }
  return runTool('multi_edit', () =>
    multiEditFile(runtime, { ...input, hosts: scope.hosts }, context),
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
    return runTool('delete_file', () =>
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
  const change = pathChangeRisk(runtime, scope.hosts, [path], 'delete');
  return runTool('delete_file', async () => {
    const result = await runRemoteCommand(
      runtime,
      { hosts: scope.hosts, command: `delete ${path}` },
      context,
      {
        name: 'delete_file',
        action: 'delete',
        capabilities: change.capabilities,
        risk: change.risk,
        reason: change.critical ? `Deletes a file or directory on the target. ${CRITICAL_PATH_REASON}` : 'Deletes a file or directory on the target.',
        execute: async (host) => {
          const started = Date.now();
          await sessions.deletePath!(host, path, recursive, timeoutMs);
          return succeeded(`Deleted ${path}${recursive ? ' (recursive)' : ''}`, started);
        },
      },
    );
    return {
      ...result,
      summary: result.ok ? `Deleted ${path}` : `Delete failed for ${path}`,
    };
  });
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
    return runTool('move_file', () =>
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
  const change = pathChangeRisk(runtime, scope.hosts, [from, to], 'write');
  return runTool('move_file', async () => {
    const result = await runRemoteCommand(
      runtime,
      { hosts: scope.hosts, command: `move ${from} -> ${to}` },
      context,
      {
        name: 'move_file',
        action: 'move',
        capabilities: change.capabilities,
        risk: change.risk,
        reason: change.critical ? `Moves or renames a file or directory on the target. ${CRITICAL_PATH_REASON}` : 'Moves or renames a file or directory on the target.',
        execute: async (host) => {
          const started = Date.now();
          await sessions.movePath!(host, from, to, timeoutMs);
          return succeeded(`Moved ${from} to ${to}`, started);
        },
      },
    );
    return {
      ...result,
      summary: result.ok ? `Moved ${from} to ${to}` : `Move failed for ${from}`,
    };
  });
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
    return runTool('mkdir', () =>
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
  const change = pathChangeRisk(runtime, scope.hosts, [path], 'write');
  return runTool('mkdir', async () => {
    const result = await runRemoteCommand(
      runtime,
      { hosts: scope.hosts, command: `mkdir ${path}` },
      context,
      {
        name: 'mkdir',
        action: 'mkdir',
        capabilities: change.capabilities,
        risk: change.risk,
        reason: change.critical ? `Creates a directory on the target. ${CRITICAL_PATH_REASON}` : 'Creates a directory on the target.',
        execute: async (host) => {
          const started = Date.now();
          await sessions.makeDirectory!(host, path, recursive, timeoutMs);
          return succeeded(`Created directory ${path}`, started);
        },
      },
    );
    return {
      ...result,
      summary: result.ok ? `Created directory ${path}` : `mkdir failed for ${path}`,
    };
  });
}

export async function runCommand(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const scope = resolveScope(input, context);
  if ('error' in scope) return scopedError(runtime, 'run_command', scope.error);
  if (scope.scope === 'local') {
    if (input.background === true) {
      return scopedError(runtime, 'run_command', 'background is supported only for remote commands');
    }
    return runTool('run_command', () =>
      runLocalCommand(runtime, input, context),
    );
  }
  return runTool('run_command', () =>
    runRemoteCommand(runtime, { ...input, hosts: scope.hosts }, context),
  );
}
