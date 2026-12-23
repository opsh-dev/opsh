import type { RiskLevel } from '../../config/types.js';
import type { AuditAction, Capability } from '../../core/types.js';
import type { Workspace } from '../../core/workspace.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { classifyWritePath } from '../../safety/paths.js';
import { auditTool } from './audit.js';
import { runCommand } from './commands.js';
import { localToolResult, sftpResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { openFileScope, operationTimeout, textInput } from './scope.js';
import type { ToolContext, ToolResult } from './types.js';

const CRITICAL_PATH_REASON =
  'The path is system configuration, a boot file, an account database, or an executable.';

/** A change to a path itself rather than to file content: delete, move, or mkdir. */
interface PathOperation {
  tool: 'delete_file' | 'move_file' | 'mkdir';
  action: AuditAction;
  capability: 'write' | 'delete';
  /** Required inputs by name; every one is checked against the critical paths. */
  paths: Record<string, string>;
  /** What the operator approves and the audit log records, such as `move a -> b`. */
  command: string;
  /** One sentence for the approval dialog. */
  effect: string;
  done: string;
  failed: string;
  local: {
    approve(workspace: Workspace): Promise<CommandApprovalResult>;
    apply(workspace: Workspace): Promise<{ summary?: string; data: unknown }>;
  };
  /** Absent when the transport cannot do it. */
  remote: ((host: string, timeoutMs: number) => Promise<void>) | undefined;
}

/** Risk and capabilities of a remote path change, matching `write_file` on critical paths. */
function pathChangeRisk(
  runtime: ToolRuntime,
  hosts: string[],
  operation: PathOperation,
): { risk: RiskLevel; capabilities: Capability[]; reason: string } {
  const critical = hosts.some((host) => {
    const { platform } = runtime.options.targets.profile(host);
    return Object.values(operation.paths).some((path) => classifyWritePath(path, platform) === 'critical');
  });
  return {
    risk: critical || operation.capability === 'delete' ? 'destructive' : 'modifying',
    capabilities: critical ? [operation.capability, 'fs.write.critical'] : [operation.capability],
    reason: critical ? `${operation.effect} ${CRITICAL_PATH_REASON}` : operation.effect,
  };
}

async function changePath(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
  operation: PathOperation,
): Promise<ToolResult> {
  const { tool, action, command } = operation;
  const path = Object.values(operation.paths)[0]!;
  const scope = await openFileScope(runtime, context, input, {
    tool,
    action,
    verb: action,
    capability: operation.capability,
    path,
  });
  if ('blocked' in scope) return scope.blocked;
  for (const [name, value] of Object.entries(operation.paths)) {
    if (!value) return scope.refuse(`${name} must be a non-empty string`);
  }

  if (scope.workspace) {
    const { workspace } = scope;
    try {
      const approval = await operation.local.approve(workspace);
      const started = Date.now();
      const audit = (decision: 'allow' | 'deny'): Promise<void> =>
        auditTool(runtime, context, {
          host: 'local',
          scope: 'local',
          command,
          risk: operation.capability === 'delete' ? 'destructive' : 'modifying',
          approvalSource: approval.source,
          exitCode: decision === 'allow' ? 0 : null,
          durationMs: Date.now() - started,
          action,
          decision,
          path,
          ...(approval.rule ? { policyRule: approval.rule } : {}),
          ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
        });
      if (!approval.approved) {
        await audit('deny');
        return scope.refuse(approval.reason ?? `${operation.failed}: not approved`);
      }
      const { summary, data } = await operation.local.apply(workspace);
      await audit('allow');
      return { ...localToolResult(tool, summary ?? operation.done, '', started), data };
    } catch (error) {
      return scope.refuse(runtime.options.redactor.redact((error as Error).message));
    }
  }

  const { remote } = operation;
  if (!remote) return scope.refuse(`This transport does not support SFTP ${action}.`);
  const timeoutMs = operationTimeout(runtime, input);
  const result = await runCommand(runtime, { hosts: scope.hosts, command }, context, {
    name: tool,
    action,
    path,
    ...pathChangeRisk(runtime, scope.hosts, operation),
    execute: async (host) => {
      const started = Date.now();
      await remote(host, timeoutMs);
      return sftpResult(operation.done, started);
    },
  });
  return { ...result, summary: result.ok ? operation.done : operation.failed };
}

export function deleteFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { approvals, sessions } = runtime.options;
  const path = textInput(input, 'path');
  const recursive = input.recursive === true;
  return changePath(runtime, input, context, {
    tool: 'delete_file',
    action: 'delete',
    capability: 'delete',
    paths: { path },
    command: `delete ${path}`,
    effect: 'Deletes a file or directory on the target.',
    done: `Deleted ${path}${recursive ? ' (recursive)' : ''}`,
    failed: `Delete failed for ${path}`,
    local: {
      approve: (workspace) =>
        approvals.approveLocalDelete(
          workspace.resolve(path),
          `Path: ${path}\nRecursive: ${recursive ? 'yes' : 'no'}\nThe entry is moved to .opsh/trash after approval.`,
          context.signal,
        ),
      apply: async (workspace) => {
        const removed = await workspace.remove(path, { recursive });
        return {
          summary: `Deleted ${path} (${removed.type}); moved to ${removed.trashPath}`,
          data: removed,
        };
      },
    },
    remote:
      sessions.deletePath &&
      ((host, timeoutMs) => sessions.deletePath!(host, path, recursive, timeoutMs)),
  });
}

export function moveFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { approvals, sessions } = runtime.options;
  const from = textInput(input, 'from');
  const to = textInput(input, 'to');
  return changePath(runtime, input, context, {
    tool: 'move_file',
    action: 'move',
    capability: 'write',
    paths: { from, to },
    command: `move ${from} -> ${to}`,
    effect: 'Moves or renames a file or directory on the target.',
    done: `Moved ${from} to ${to}`,
    failed: `Move failed for ${from}`,
    local: {
      approve: (workspace) =>
        approvals.approveLocalMove(workspace.resolve(from), workspace.resolve(to), context.signal),
      apply: async (workspace) => ({ data: await workspace.move(from, to) }),
    },
    remote:
      sessions.movePath && ((host, timeoutMs) => sessions.movePath!(host, from, to, timeoutMs)),
  });
}

export function mkdir(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { approvals, sessions } = runtime.options;
  const path = textInput(input, 'path');
  const recursive = input.recursive !== false;
  return changePath(runtime, input, context, {
    tool: 'mkdir',
    action: 'mkdir',
    capability: 'write',
    paths: { path },
    command: `mkdir ${path}`,
    effect: 'Creates a directory on the target.',
    done: `Created directory ${path}`,
    failed: `mkdir failed for ${path}`,
    local: {
      approve: (workspace) => approvals.approveLocalMkdir(workspace.resolve(path), context.signal),
      apply: async (workspace) => ({ data: await workspace.mkdir(path, { recursive }) }),
    },
    remote:
      sessions.makeDirectory &&
      ((host, timeoutMs) => sessions.makeDirectory!(host, path, recursive, timeoutMs)),
  });
}
