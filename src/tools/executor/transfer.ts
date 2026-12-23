import { classifyWritePath } from '../../safety/paths.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { mapLimit } from '../../util/mapLimit.js';
import { auditTool } from './audit.js';
import { hashContent } from './diff.js';
import { HostTarget, isMissingFileError, WRITE_LIMIT_BYTES } from './fileOps.js';
import { failedHostResult, localBlockedResult, localToolResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { containHosts, sftpError, textInput } from './scope.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

type Direction = 'upload' | 'download';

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

  const audit = (
    host: string,
    approval: CommandApprovalResult,
    decision: 'allow' | 'deny',
    durationMs = 0,
  ): Promise<void> =>
    auditTool(runtime, context, {
      host,
      scope: 'transfer',
      command:
        direction === 'upload'
          ? `upload_file ${localPath} -> ${remotePath}`
          : `download_file ${remotePath} -> ${localPath}`,
      risk: direction === 'upload' ? 'modifying' : 'read-only',
      approvalSource: approval.source,
      exitCode: decision === 'allow' ? 0 : null,
      durationMs,
      action: direction,
      decision,
      path: direction === 'upload' ? remotePath : localPath,
      ...(approval.rule ? { policyRule: approval.rule } : {}),
      ...(approval.capabilities ? { capabilities: approval.capabilities } : {}),
    });
  return { workspace, localPath, remotePath, hosts, refuse, audit };
}

export async function uploadFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const transfer = await openTransfer(runtime, input, context, 'upload');
  if ('blocked' in transfer) return transfer.blocked;
  const { workspace, localPath, remotePath, hosts, refuse, audit } = transfer;
  const { approvals, config, redactor, targets } = runtime.options;
  try {
    const file = await workspace.readText(localPath, WRITE_LIMIT_BYTES);
    const platforms = hosts.map((host) => targets.profile(host).platform);
    const approval = await approvals.approveTransfer(
      'upload',
      localPath,
      remotePath,
      hosts,
      file.size,
      file.hash,
      file.content.length <= 20_000 ? file.content : undefined,
      context.signal,
      platforms.find((platform) => classifyWritePath(remotePath, platform) === 'critical') ??
        platforms[0],
    );
    if (!approval.approved) {
      for (const host of hosts) await audit(host, approval, 'deny');
      return refuse(approval.reason ?? 'Upload denied');
    }
    // The approval wait is not part of the transfer.
    const started = Date.now();
    const results = await mapLimit(hosts, config.concurrency, async (host): Promise<ToolHostResult> => {
      const target = new HostTarget(runtime, host);
      try {
        const previous = await target.snapshot(remotePath);
        const { backupPath } = await target.writeAtomic(remotePath, file.content, {
          mode: previous.mode,
          previous,
        });
        await audit(host, approval, 'allow', Date.now() - started);
        return {
          host,
          status: 'ok',
          exitCode: 0,
          durationMs: Date.now() - started,
          stdout: `Uploaded ${file.size} bytes${backupPath ? `, backup ${backupPath}` : ''}`,
          stderr: '',
        };
      } catch (error) {
        return failedHostResult(host, started, redactor.redact((error as Error).message));
      }
    });
    const done = results.filter((entry) => entry.status === 'ok').length;
    return {
      tool: 'upload_file',
      ok: done === results.length,
      summary: `Uploaded ${localPath} to ${done}/${results.length} hosts`,
      results,
      data: { localPath, remotePath, size: file.size, hash: file.hash },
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
  const { workspace, localPath, remotePath, hosts, refuse, audit } = transfer;
  const { approvals, redactor, targets } = runtime.options;
  if (hosts.length !== 1) return refuse('download_file requires exactly one connected host.');
  const host = hosts[0]!;
  const readStarted = Date.now();
  try {
    const file = await new HostTarget(runtime, host).read(remotePath, WRITE_LIMIT_BYTES);
    if (file.truncated) {
      return localBlockedResult('download_file', `remote file is larger than ${WRITE_LIMIT_BYTES} bytes`);
    }
    if (file.content.includes('\u0000')) {
      return localBlockedResult('download_file', 'binary downloads are not supported yet');
    }
    const contentHash = hashContent(file.content);
    let previous: { exists: boolean; hash: string };
    try {
      const existing = await workspace.readText(localPath, WRITE_LIMIT_BYTES);
      previous = { exists: true, hash: existing.hash };
    } catch (error) {
      if (!isMissingFileError(error)) {
        return localBlockedResult(
          'download_file',
          redactor.redact(`local destination cannot be replaced safely: ${(error as Error).message}`),
        );
      }
      previous = { exists: false, hash: hashContent('') };
    }
    const readMs = Date.now() - readStarted;
    const approval = await approvals.approveTransfer(
      'download',
      localPath,
      remotePath,
      [host],
      file.size,
      contentHash,
      undefined,
      context.signal,
      targets.profile(host).platform,
    );
    if (!approval.approved) {
      await audit(host, approval, 'deny');
      return refuse(approval.reason ?? 'Download denied');
    }
    // Count the read before the approval, but not the wait for it.
    const started = Date.now() - readMs;
    const written = await workspace.writeAtomic(localPath, file.content, { expected: previous });
    await audit(host, approval, 'allow', Date.now() - started);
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
    return localBlockedResult('download_file', redactor.redact((error as Error).message));
  }
}
