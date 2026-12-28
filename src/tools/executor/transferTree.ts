import type { TargetPlatform } from '../../config/types.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { classifyWritePath } from '../../safety/paths.js';
import { TRANSFER_CHUNK_BYTES, type PathKind } from '../../ssh/transfer.js';
import { mapLimit } from '../../util/mapLimit.js';
import { formatBytes } from '../../util/progress.js';
import { prepareSudo } from './commands.js';
import { isMissingFileError } from './fileOps.js';
import { failedHostResult, localToolResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { startProgress, TRANSFER_LIMIT_BYTES, type OpenTransfer } from './transferContext.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

/** Enough for a site or a configuration tree, and few enough to list in the approval dialog. */
const MAX_TREE_ENTRIES = 5_000;

const totalSize = (files: readonly { size: number }[]): number =>
  files.reduce((total, file) => total + file.size, 0);

function refuseTooLarge(size: number, path: string): void {
  if (size > TRANSFER_LIMIT_BYTES) {
    throw new Error(`${path} holds ${formatBytes(size)}; the limit is ${formatBytes(TRANSFER_LIMIT_BYTES)}`);
  }
}

/**
 * Copy files side by side and stop at the first failure. Files already copied
 * stay: each one is complete, and removing them could remove what was there.
 */
async function copyFiles<T extends { path: string }>(
  files: readonly T[],
  filesAtOnce: number,
  signal: AbortSignal,
  copy: (file: T) => Promise<void>,
): Promise<void> {
  let copied = 0;
  let failure: string | undefined;
  await mapLimit(files, filesAtOnce, async (file) => {
    if (failure !== undefined || signal.aborted) return;
    try {
      await copy(file);
      copied++;
    } catch (error) {
      failure ??= `${file.path}: ${(error as Error).message}`;
    }
  });
  if (failure === undefined && !signal.aborted) return;
  throw new Error(`Copied ${copied} of ${files.length} files, then stopped. ${failure ?? 'Transfer cancelled'}`);
}

/** Why a directory cannot be merged into what a host has. */
function conflict(kinds: ReadonlyMap<string, PathKind>, directories: readonly string[]): string | undefined {
  const isDirectory = new Set(directories);
  for (const [path, kind] of kinds) {
    if (kind === 'missing' || kind === (isDirectory.has(path) ? 'directory' : 'file')) continue;
    return `${path} is a ${kind === 'link' ? 'symbolic link' : kind === 'other' ? 'special file' : kind}, not a ${isDirectory.has(path) ? 'directory' : 'file'}`;
  }
  return undefined;
}

export async function uploadTree(
  runtime: ToolRuntime,
  context: ToolContext,
  transfer: OpenTransfer,
): Promise<ToolResult> {
  const { workspace, localPath, hosts, refuse, audit, connect, sudo, refusedByMode } = transfer;
  const { approvals, config, redactor, targets } = runtime.options;
  const remotePath = transfer.remotePath.replace(/(?<=.)[/\\]+$/, '');
  const at = (path: string): string => `${remotePath.replace(/\/$/, '')}/${path}`;

  const tree = await workspace.tree(localPath, MAX_TREE_ENTRIES);
  refuseTooLarge(totalSize(tree.files), localPath);
  const files: { path: string; executable: boolean; size: number; hash: string }[] = [];
  for (const { path, executable } of tree.files) {
    context.signal.throwIfAborted();
    files.push({ path, executable, ...(await workspace.inspect(`${localPath}/${path}`)) });
  }
  const size = totalSize(files);
  refuseTooLarge(size, localPath);

  // What each host has now decides what the operator is told gets replaced.
  const directories = [remotePath, ...tree.directories.map(at)];
  const present = new Map<string, ReadonlyMap<string, PathKind>>();
  if (!refusedByMode) {
    if (sudo) await prepareSudo(runtime, hosts, context.signal);
    const paths = [...directories, ...files.map((file) => at(file.path))];
    const problems = await mapLimit(hosts, config.concurrency, async (host) => {
      try {
        const kinds = await connect(host, (session) => session.kinds(paths));
        const found = new Map(paths.map((path, index) => [path, kinds[index]!]));
        present.set(host, found);
        return conflict(found, directories);
      } catch (error) {
        return (error as Error).message;
      }
    });
    const problem = hosts.flatMap((host, index) => (problems[index] ? [`${host}: ${problems[index]}`] : []));
    if (problem.length > 0) return refuse(redactor.redact(problem.join('\n')));
  }

  const platforms = hosts.map((host) => targets.profile(host).platform);
  const isCritical = (platform: TargetPlatform): boolean =>
    [remotePath, ...files.map((file) => at(file.path))].some(
      (path) => classifyWritePath(path, platform) === 'critical',
    );
  const approval = await approvals.approveTransfer(
    {
      direction: 'upload',
      localPath,
      remotePath,
      hosts,
      size,
      platform: platforms.find(isCritical) ?? platforms[0],
      sudo,
      tree: {
        directories: tree.directories.length,
        skipped: tree.skipped,
        files: files.map((file) => ({
          path: file.path,
          size: file.size,
          replaces: hosts.filter((host) => present.get(host)?.get(at(file.path)) === 'file'),
        })),
      },
    },
    context.signal,
  );
  const note = ` (directory, ${files.length} files, ${size} bytes)`;
  if (!approval.approved) {
    for (const host of hosts) await audit(host, approval, 'deny', 0, false, note);
    return refuse(approval.reason ?? 'Upload denied');
  }

  const started = Date.now();
  const results = await mapLimit(hosts, config.concurrency, async (host): Promise<ToolHostResult> => {
    const onProgress = startProgress(runtime, 'upload_file', host, size);
    const kinds = present.get(host)!;
    try {
      await connect(host, async (session) => {
        const missing = directories.filter((path) => kinds.get(path) === 'missing');
        if (missing.length > 0) await session.makeDirectories(missing);
        await copyFiles(files, session.filesAtOnce, context.signal, async (file) => {
          const source = workspace.stream(`${localPath}/${file.path}`, TRANSFER_CHUNK_BYTES);
          await session.upload(at(file.path), source, {
            size: file.size,
            hash: file.hash,
            mode: file.executable ? 0o755 : 0o644,
            replaces: kinds.get(at(file.path)) === 'file',
            onProgress,
          });
        });
      });
      await audit(host, approval, 'allow', Date.now() - started, false, note);
      const replaced = files.filter((file) => kinds.get(at(file.path)) === 'file').length;
      return {
        host,
        status: 'ok',
        exitCode: 0,
        durationMs: Date.now() - started,
        stdout: treeSummary('Uploaded', files.length, size, replaced, tree.skipped),
        stderr: '',
      };
    } catch (error) {
      await audit(host, approval, 'allow', Date.now() - started, true, note);
      return failedHostResult(host, started, redactor.redact((error as Error).message));
    }
  });
  const done = results.filter((entry) => entry.status === 'ok').length;
  return {
    tool: 'upload_file',
    ok: done === results.length,
    summary: `Uploaded directory ${localPath} to ${done}/${results.length} hosts`,
    results,
    data: { localPath, remotePath, files: files.length, size },
  };
}

function treeSummary(verb: string, files: number, size: number, replaced: number, skipped: number): string {
  return [
    `${verb} ${files} files, ${formatBytes(size)}`,
    ...(replaced > 0 ? [`replaced ${replaced}, with the previous versions kept as .opsh.bak`] : []),
    ...(skipped > 0 ? [`skipped ${skipped} links, special files, backups, or unusual names`] : []),
  ].join('; ');
}

export async function downloadTree(
  runtime: ToolRuntime,
  context: ToolContext,
  transfer: OpenTransfer,
  host: string,
): Promise<ToolResult> {
  const { workspace, localPath, refuse, audit, connect, sudo } = transfer;
  const { approvals, targets } = runtime.options;
  const remotePath = transfer.remotePath.replace(/(?<=.)[/\\]+$/, '');
  const remoteAt = (path: string): string => `${remotePath.replace(/\/$/, '')}/${path}`;
  const localAt = (path: string): string => `${localPath}/${path}`;

  const tree = await connect(host, (session) => session.list(remotePath, MAX_TREE_ENTRIES));
  const size = totalSize(tree.files);
  refuseTooLarge(size, remotePath);
  const previous = new Map<string, { exists: boolean; hash?: string }>();
  for (const { path } of tree.files) {
    context.signal.throwIfAborted();
    try {
      previous.set(path, { exists: true, hash: (await workspace.inspect(localAt(path))).hash });
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      previous.set(path, { exists: false });
    }
  }
  const replaced = tree.files.filter((file) => previous.get(file.path)!.exists);

  const approval: CommandApprovalResult = await approvals.approveTransfer(
    {
      direction: 'download',
      localPath,
      remotePath,
      hosts: [host],
      size,
      platform: targets.profile(host).platform,
      sudo,
      tree: {
        directories: tree.directories.length,
        skipped: tree.skipped,
        files: tree.files.map((file) => ({
          path: file.path,
          size: file.size,
          replaces: previous.get(file.path)!.exists ? ['local'] : [],
        })),
      },
    },
    context.signal,
  );
  const note = ` (directory, ${tree.files.length} files, ${size} bytes)`;
  if (!approval.approved) {
    await audit(host, approval, 'deny', 0, false, note);
    return refuse(approval.reason ?? 'Download denied');
  }

  const started = Date.now();
  const onProgress = startProgress(runtime, 'download_file', 'local', size);
  const changed: string[] = [];
  try {
    await workspace.mkdir(localPath);
    for (const directory of tree.directories) await workspace.mkdir(localAt(directory));
    await connect(host, (session) =>
      copyFiles(tree.files, session.filesAtOnce, context.signal, async (file) => {
        await workspace.receive(
          localAt(file.path),
          previous.get(file.path)!,
          async (write) => {
            const result = await session.download(remoteAt(file.path), file, write, onProgress);
            if (result.changed) changed.push(file.path);
          },
          // Only root could read it on the host, so do not share it here.
          (file.executable ? 0o755 : 0o644) & (sudo ? 0o700 : 0o777),
        );
      }),
    );
  } catch (error) {
    await audit(host, approval, 'allow', Date.now() - started, true, note);
    throw error;
  }
  await audit(host, approval, 'allow', Date.now() - started, false, note);
  return {
    ...localToolResult(
      'download_file',
      `Downloaded directory ${remotePath} from ${host} to ${localPath}`,
      [
        treeSummary('Downloaded', tree.files.length, size, replaced.length, tree.skipped),
        ...(changed.length > 0
          ? [`note: changed on the host during the transfer, so the copy may mix old and new content: ${changed.join(', ')}`]
          : []),
      ].join('\n'),
      started,
    ),
    data: { localPath, remotePath, host, files: tree.files.length, size },
  };
}
