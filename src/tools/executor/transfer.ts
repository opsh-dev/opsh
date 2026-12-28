import { classifyWritePath } from '../../safety/paths.js';
import { TRANSFER_CHUNK_BYTES } from '../../ssh/transfer.js';
import { mapLimit } from '../../util/mapLimit.js';
import { prepareSudo } from './commands.js';
import { isMissingFileError } from './fileOps.js';
import { failedHostResult, localBlockedResult, localToolResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { openTransfer, startProgress, TRANSFER_LIMIT_BYTES } from './transferContext.js';
import { downloadTree, uploadTree } from './transferTree.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

/** A text upload up to this size is shown in the approval dialog. */
const PREVIEW_BYTES = 20_000;
/** Redaction masks a full 64-character hash like a key; half of it is still enough to compare files. */
const shortHash = (hash: string): string => hash.slice(0, 32);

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
    if (await workspace.isDirectory(localPath)) return await uploadTree(runtime, context, transfer);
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
      ? { size: 0, mtimeMs: 0, directory: undefined }
      : await connect(host, (session) => session.stat(remotePath));
    if (file.directory) return await downloadTree(runtime, context, transfer, host);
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
