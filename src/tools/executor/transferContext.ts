import type { CommandApprovalResult } from '../../safety/approval.js';
import { isSudoPasswordError } from '../../safety/sudo.js';
import type { TransferSession } from '../../ssh/transfer.js';
import { auditTool } from './audit.js';
import { sudoFileError } from './files.js';
import { localBlockedResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { containHosts, sftpError, textInput } from './scope.js';
import type { ToolContext, ToolResult } from './types.js';

type Direction = 'upload' | 'download';

/** Transfers stream, so this bounds a mistake rather than memory. */
export const TRANSFER_LIMIT_BYTES = 1024 * 1024 * 1024;

const PROGRESS_INTERVAL_MS = 500;

/** Show the host as running, and return a callback that reports how far it is. */
export function startProgress(
  runtime: ToolRuntime,
  tool: string,
  host: string,
  total: number,
): (bytes: number) => void {
  runtime.emit({ type: 'host-start', name: tool, host });
  let done = 0;
  let last = Date.now();
  return (bytes) => {
    done += bytes;
    if (Date.now() - last < PROGRESS_INTERVAL_MS) return;
    last = Date.now();
    runtime.emit({ type: 'host-progress', host, done, total });
  };
}

/** Everything both directions validate and record in the same way. */
export async function openTransfer(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
  direction: Direction,
) {
  const tool = `${direction}_file`;
  const { workspace } = context;
  if (!workspace) return { blocked: localBlockedResult(tool, 'No local workspace is active.') };
  const localPath = textInput(input, 'local_path');
  const remotePath = textInput(input, 'remote_path');
  const contained = await containHosts(
    runtime,
    context,
    input.hosts,
    {
      tool,
      action: direction,
      verb: direction,
      capability: direction === 'upload' ? 'local.transfer.up' : 'local.transfer.down',
      path: remotePath,
    },
    'transfer',
  );
  if ('blocked' in contained) return contained;
  if (!localPath) return { blocked: localBlockedResult(tool, 'local_path must be a non-empty string') };
  if (!remotePath) return { blocked: localBlockedResult(tool, 'remote_path must be a non-empty string') };

  const refuse = (reason: string): ToolResult => runtime.blockedResult(tool, contained.hosts, reason);
  const hosts = contained.hosts.filter(
    (host) => runtime.options.sessions.status(host) === 'connected',
  );
  if (hosts.length === 0) return { blocked: refuse('No connected hosts.') };
  const unsupported = sftpError(runtime, hosts);
  if (unsupported) return { blocked: refuse(unsupported) };
  const { approvals, config, sessions, sudo: access } = runtime.options;
  if (!sessions.openTransfers) return { blocked: refuse('This transport does not support file transfers.') };
  const sudo = input.sudo === true;
  const sudoError = sudo && sudoFileError(runtime, hosts, remotePath);
  if (sudoError) return { blocked: refuse(sudoError) };

  const audit = (
    host: string,
    approval: CommandApprovalResult,
    decision: 'allow' | 'deny',
    durationMs = 0,
    failed = false,
    note = '',
  ): Promise<void> =>
    auditTool(runtime, context, {
      host,
      scope: 'transfer',
      command: `${
        direction === 'upload'
          ? `upload_file ${localPath} -> ${remotePath}`
          : `download_file ${remotePath} -> ${localPath}`
      }${note}${sudo ? ' (sudo)' : ''}`,
      risk: direction === 'upload' ? 'modifying' : 'read-only',
      approvalSource: approval.source,
      exitCode: decision !== 'allow' ? null : failed ? 1 : 0,
      durationMs,
      action: direction,
      decision,
      path: direction === 'upload' ? remotePath : localPath,
      ...(approval.rule ? { policyRule: approval.rule } : {}),
      ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
    });
  /** Work with the files of one host, and forget a password that sudo refused. */
  const connect = async <T>(host: string, run: (session: TransferSession) => Promise<T>): Promise<T> => {
    let session: TransferSession | undefined;
    try {
      session = await sessions.openTransfers!(
        host,
        { idleTimeoutMs: config.commandTimeoutMs, signal: context.signal },
        sudo ? await access.access(host, context.signal) : undefined,
      );
      return await run(session);
    } catch (error) {
      if (sudo && isSudoPasswordError((error as Error).message)) access.clear(host);
      throw error;
    } finally {
      session?.close();
    }
  };
  // Plan mode refuses every transfer. Do not use root to find that out.
  const refusedByMode = sudo && approvals.getMode() === 'plan';
  return { workspace, localPath, remotePath, hosts, refuse, audit, connect, sudo, refusedByMode };
}

/** A validated transfer that may ask for its approval. */
export type OpenTransfer = Exclude<Awaited<ReturnType<typeof openTransfer>>, { blocked: ToolResult }>;
