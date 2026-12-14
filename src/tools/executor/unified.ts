import type { ExecResult, RemoteDirectoryEntry } from '../../core/types.js';
import type { RiskLevel } from '../../config/types.js';
import { profileLabel } from '../../core/profile.js';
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
import { remoteSearch } from './search.js';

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

/**
 * Emit one live start/result pair for every unified tool. Backends only run the
 * work; this wrapper owns the event contract so local and remote cannot drift.
 */
async function runTool(
  runtime: ToolRuntime,
  tool: string,
  summary: string,
  hosts: string[],
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  runtime.emit({
    type: 'tool-start',
    name: tool,
    summary: runtime.options.redactor.redact(summary),
    hosts,
  });
  const result = await run();
  runtime.emit({ type: 'tool-result', name: tool, result });
  return retag(result, tool);
}

function withRisk(risk: RiskLevel, text: string): string {
  return `${risk}: ${text}`;
}

function commandRisk(runtime: ToolRuntime, input: Record<string, unknown>): RiskLevel {
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const risk = runtime.options.classifier.classify(command).level;
  return input.sudo === true && risk === 'read-only' ? 'modifying' : risk;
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
  const target = path || '.';
  if (scope.scope === 'local') {
    return runTool(runtime, 'list_files', withRisk('read-only', target), ['local'], () =>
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
  return runTool(runtime, 'list_files', withRisk('read-only', target), scope.hosts, async () => {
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
  const path = pathOf(input);
  const command = `glob ${pattern}${path ? ` ${path}` : ''}`;
  const summary = withRisk('read-only', `${pattern}${path ? ` in ${path}` : ''}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'glob', summary, ['local'], () =>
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
  return runTool(runtime, 'glob', summary, scope.hosts, () =>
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
  const path = pathOf(input);
  const command = `grep ${pattern}${path ? ` ${path}` : ''}`;
  const summary = withRisk('read-only', `${pattern}${path ? ` in ${path}` : ''}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'grep', summary, ['local'], () =>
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
  return runTool(runtime, 'grep', summary, scope.hosts, () =>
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
  const summary = withRisk('read-only', `read ${pathOf(input)}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'read_file', summary, ['local'], () =>
      localRead(runtime, input, context),
    );
  }
  return runTool(runtime, 'read_file', summary, scope.hosts, () =>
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
  const summary = withRisk('modifying', `write ${pathOf(input)}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'write_file', summary, ['local'], () =>
      localWrite(runtime, input, context),
    );
  }
  return runTool(runtime, 'write_file', summary, scope.hosts, () =>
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
  const summary = withRisk('modifying', `edit ${pathOf(input)}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'edit_file', summary, ['local'], () =>
      localEdit(runtime, input, context),
    );
  }
  return runTool(runtime, 'edit_file', summary, scope.hosts, () =>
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
  const summary = withRisk('modifying', `multi-edit ${pathOf(input)}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'multi_edit', summary, ['local'], () =>
      localMultiEdit(runtime, input, context),
    );
  }
  return runTool(runtime, 'multi_edit', summary, scope.hosts, () =>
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
  const summary = withRisk('destructive', path);
  if (scope.scope === 'local') {
    return runTool(runtime, 'delete_file', summary, ['local'], () =>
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
  return runTool(runtime, 'delete_file', summary, scope.hosts, async () => {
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
  const summary = withRisk('modifying', `${from} -> ${to}`);
  if (scope.scope === 'local') {
    return runTool(runtime, 'move_file', summary, ['local'], () =>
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
  return runTool(runtime, 'move_file', summary, scope.hosts, async () => {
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
  const summary = withRisk('modifying', path);
  if (scope.scope === 'local') {
    return runTool(runtime, 'mkdir', summary, ['local'], () =>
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
  return runTool(runtime, 'mkdir', summary, scope.hosts, async () => {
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
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const summary = withRisk(commandRisk(runtime, input), command);
  if (scope.scope === 'local') {
    if (input.background === true) {
      return scopedError(runtime, 'run_command', 'background is supported only for remote commands');
    }
    return runTool(runtime, 'run_command', summary, ['local'], () =>
      runLocalCommand(runtime, input, context),
    );
  }
  return runTool(runtime, 'run_command', summary, scope.hosts, () =>
    runRemoteCommand(runtime, { ...input, hosts: scope.hosts }, context),
  );
}
