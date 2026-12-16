import { profileLabel } from '../../core/profile.js';
import type { AuditAction, Capability } from '../../core/types.js';
import type { Workspace } from '../../core/workspace.js';
import { auditTool } from './audit.js';
import { localBlockedResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult } from './types.js';

type ScopeResolution = { scope: 'local' | 'remote'; hosts: string[] };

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

/** A gated file action, as recorded when target containment rejects it. */
export interface FileAction {
  tool: string;
  action: AuditAction;
  /** Used in "attempted to <verb> outside the current target set". */
  verb: string;
  capability: Capability;
  path: string;
}

/** Enforce the target set for a file action and audit every rejected host. */
export async function containHosts(
  runtime: ToolRuntime,
  context: ToolContext,
  hosts: unknown,
  file: FileAction,
  scope: 'remote' | 'transfer' = 'remote',
): Promise<{ hosts: string[] } | { blocked: ToolResult }> {
  const validation = runtime.validateHosts(hosts, context);
  if (!validation.blocked) return { hosts: validation.hosts };
  if (validation.blocked[0]?.startsWith('hosts must')) {
    return { blocked: runtime.blockedResult(file.tool, validation.blocked, validation.blocked[0]) };
  }
  for (const host of validation.blocked) {
    await auditTool(runtime, context, {
      host,
      command: `${file.tool} ${file.path} (target denied)`,
      risk: file.action === 'read' ? 'read-only' : 'modifying',
      approvalSource: 'policy',
      action: file.action,
      scope,
      decision: 'deny',
      rule: 'target.containment',
      path: file.path,
      capabilities: [file.capability],
    });
  }
  return {
    blocked: runtime.blockedResult(
      file.tool,
      validation.blocked,
      `BLOCKED: attempted to ${file.verb} outside the current target set: ${validation.blocked.join(', ')}`,
    ),
  };
}

/** Vendor profiles have no SFTP; file tools fail closed rather than fall back to a shell. */
export function sftpError(runtime: ToolRuntime, hosts: string[]): string | undefined {
  const unsupported = hosts
    .map((host) => runtime.options.targets.profile(host))
    .find((profile) => !profile.supportsSftp);
  return unsupported && `Target profile ${profileLabel(unsupported)} has no SFTP file access.`;
}

/** Where one validated file call runs: the workspace, or hosts inside the target set. */
export type FileScope = {
  /** Refuse the call before any I/O or approval. */
  refuse(reason: string): ToolResult;
} & ({ workspace: Workspace; hosts?: undefined } | { workspace?: undefined; hosts: string[] });

/** Resolve the scope of a file call; a `ToolResult` means it was refused. */
export async function openFileScope(
  runtime: ToolRuntime,
  context: ToolContext,
  input: Record<string, unknown>,
  file: FileAction,
): Promise<FileScope | { blocked: ToolResult }> {
  const resolved = resolveScope(input, context);
  if ('error' in resolved) return { blocked: runtime.blockedResult(file.tool, [], resolved.error) };
  if (resolved.scope === 'local') {
    if (!context.workspace) {
      return { blocked: localBlockedResult(file.tool, 'No local workspace is active.') };
    }
    return {
      workspace: context.workspace,
      refuse: (reason) => localBlockedResult(file.tool, reason),
    };
  }
  const contained = await containHosts(runtime, context, resolved.hosts, file);
  if ('blocked' in contained) return contained;
  const { hosts } = contained;
  const refuse = (reason: string): ToolResult => runtime.blockedResult(file.tool, hosts, reason);
  const unsupported = sftpError(runtime, hosts);
  return unsupported ? { blocked: refuse(unsupported) } : { hosts, refuse };
}

export function textInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Seconds requested by the model, clamped to five times the configured timeout. */
export function operationTimeout(runtime: ToolRuntime, input: Record<string, unknown>): number {
  const configured = runtime.options.config.commandTimeoutMs;
  const requested =
    typeof input.timeout === 'number' && input.timeout > 0 ? input.timeout * 1000 : configured;
  return Math.max(1_000, Math.min(requested, Math.max(configured, 1_000) * 5));
}
