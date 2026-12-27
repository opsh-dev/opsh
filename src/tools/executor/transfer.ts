import { classifyWritePath } from '../../safety/paths.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { isSudoPasswordError } from '../../safety/sudo.js';
import { TRANSFER_CHUNK_BYTES, type TransferSession } from '../../ssh/transfer.js';
import { mapLimit } from '../../util/mapLimit.js';
import { auditTool } from './audit.js';
import { prepareSudo } from './commands.js';
import { isMissingFileError } from './fileOps.js';
import { sudoFileError } from './files.js';
import { failedHostResult, localBlockedResult, localToolResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { containHosts, sftpError, textInput } from './scope.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

type Direction = 'upload' | 'download';

/** Transfers stream, so this bounds a mistake rather than memory. */
export const TRANSFER_LIMIT_BYTES = 1024 * 1024 * 1024;
/** A text upload up to this size is shown in the approval dialog. */
const PREVIEW_BYTES = 20_000;
/** Redaction masks a full 64-character hash like a key; half of it is still enough to compare files. */
const shortHash = (hash: string): string => hash.slice(0, 32);

const PROGRESS_INTERVAL_MS = 500;

/** Show the host as running, and return a callback that reports how far it is. */
function startProgress(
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
async function openTransfer(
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
  ): Promise<void> =>
    auditTool(runtime, context, {
      host,
      scope: 'transfer',
      command: `${
        direction === 'upload'
          ? `upload_file ${localPath} -> ${remotePath}`
          : `download_file ${remotePath} -> ${localPath}`
      }${sudo ? ' (sudo)' : ''}`,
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

export async function uploadFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const transfer = await openTransfer(runtime, input, context, 'upload');
  if ('blocked' in transfer) return transfer.blocked;
  const { workspace, localPath, remotePath, hosts, refuse, audit, connect, sudo } = transfer;
  const { approvals, config, redactor, targets } = runtime.options;
  try {
    const file = await workspace.inspect(localPath, {
      maxBytes: TRANSFER_LIMIT_BYTES,
      textBytes: PREVIEW_BYTES,
    });
    const platforms = hosts.map((host) => targets.profile(host).platform);
    const approval = await approvals.approveTransfer(
      {
        direction: 'upload',
        localPath,
        remotePath,
        hosts,
        ...file,
        platform:
          platforms.find((platform) => classifyWritePath(remotePath, platform) === 'critical') ??
          platforms[0],
        sudo,
      },
      context.signal,
    );
    if (!approval.approved) {
      for (const host of hosts) await audit(host, approval, 'deny');
      return refuse(approval.reason ?? 'Upload denied');
    }
    if (sudo) {
      try {
        await prepareSudo(runtime, hosts, context.signal);
      } catch (error) {
        for (const host of hosts) await audit(host, approval, 'allow', 0, true);
        throw error;
      }
    }
    // The approval wait is not part of the transfer.
    const started = Date.now();
    const results = await mapLimit(hosts, config.concurrency, async (host): Promise<ToolHostResult> => {
      const onProgress = startProgress(runtime, 'upload_file', host, file.size);
      try {
        const { backupPath } = await connect(host, (session) =>
          session.upload(remotePath, workspace.stream(localPath, TRANSFER_CHUNK_BYTES), {
            size: file.size,
            hash: file.hash,
            onProgress,
          }),
        );
        await audit(host, approval, 'allow', Date.now() - started);
        return {
          host,
          status: 'ok',
          exitCode: 0,
          durationMs: Date.now() - started,
          stdout: `Uploaded ${file.size} bytes, sha256 starts with ${shortHash(file.hash)}${backupPath ? `, backup ${backupPath}` : ''}`,
          stderr: '',
        };
      } catch (error) {
        await audit(host, approval, 'allow', Date.now() - started, true);
        return failedHostResult(host, started, redactor.redact((error as Error).message));
      }
    });
    const done = results.filter((entry) => entry.status === 'ok').length;
    return {
      tool: 'upload_file',
      ok: done === results.length,
      summary: `Uploaded ${localPath} to ${done}/${results.length} hosts`,
      results,
      data: { localPath, remotePath, size: file.size, hash: shortHash(file.hash) },
    };
  } catch (error) {
    return localBlockedResult('upload_file', redactor.redact((error as Error).message));
  }
}

export async function downloadFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const transfer = await openTransfer(runtime, input, context, 'download');
  if ('blocked' in transfer) return transfer.blocked;
  const { workspace, localPath, remotePath, hosts, refuse, audit, connect, sudo, refusedByMode } = transfer;
  const { approvals, redactor, targets } = runtime.options;
  if (hosts.length !== 1) return refuse('download_file requires exactly one connected host.');
  const host = hosts[0]!;
  try {
    const file = refusedByMode
      ? { size: 0, mtimeMs: 0 }
      : await connect(host, (session) => session.stat(remotePath));
    if (file.size > TRANSFER_LIMIT_BYTES) {
      return localBlockedResult('download_file', `remote file is larger than ${TRANSFER_LIMIT_BYTES} bytes`);
    }
    let previous: { exists: boolean; hash?: string };
    try {
      previous = { exists: true, hash: (await workspace.inspect(localPath)).hash };
    } catch (error) {
      if (!isMissingFileError(error)) {
        return localBlockedResult(
          'download_file',
          redactor.redact(`local destination cannot be replaced safely: ${(error as Error).message}`),
        );
      }
      previous = { exists: false };
    }
    const approval = await approvals.approveTransfer(
      {
        direction: 'download',
        localPath,
        remotePath,
        hosts: [host],
        size: file.size,
        platform: targets.profile(host).platform,
        sudo,
      },
      context.signal,
    );
    if (!approval.approved) {
      await audit(host, approval, 'deny');
      return refuse(approval.reason ?? 'Download denied');
    }
    // The approval wait is not part of the transfer.
    const started = Date.now();
    const onProgress = startProgress(runtime, 'download_file', 'local', file.size);
    let changed = false;
    try {
      const written = await workspace.receive(
        localPath,
        previous,
        async (write) => {
          ({ changed } = await connect(host, (session) =>
            session.download(remotePath, file, write, onProgress),
          ));
        },
        // Only root could read it on the host, so do not share it here.
        sudo ? 0o600 : undefined,
      );
      await audit(host, approval, 'allow', Date.now() - started);
      return {
        ...localToolResult(
          'download_file',
          `Downloaded ${remotePath} from ${host} to ${localPath} (${written.size} bytes)`,
          [
            `path: ${written.path}`,
            `size: ${written.size} bytes`,
            `sha256 starts with: ${shortHash(written.hash)}`,
            ...(written.backupPath ? [`backup: ${written.backupPath}`] : []),
            ...(changed
              ? [`note: the remote file changed during the transfer; this is a copy of its first ${file.size} bytes and may mix old and new content`]
              : []),
          ].join('\n'),
          started,
        ),
        data: { localPath, remotePath, host, size: written.size, hash: shortHash(written.hash), ...(changed ? { changed } : {}) },
      };
    } catch (error) {
      await audit(host, approval, 'allow', Date.now() - started, true);
      throw error;
    }
  } catch (error) {
    return localBlockedResult('download_file', redactor.redact((error as Error).message));
  }
}
