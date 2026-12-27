import type { Workspace } from '../../core/workspace.js';
import { classifyWritePath, type PathSensitivity } from '../../safety/paths.js';
import { hashContent, unifiedDiff } from './diff.js';
import { isSudoPasswordError } from '../../safety/sudo.js';
import type { SudoAccess } from '../../core/types.js';
import type { ToolRuntime } from './runtime.js';
import type { RemoteFileInfo } from './types.js';

/** Above this input size the inline diff is replaced with a bounded preview. */
export const MAX_DIFF_INPUT_CHARS = 200_000;
export const WRITE_LIMIT_BYTES = 1024 * 1024;
const DIFF_TIMEOUT_MS = 500;
const MAX_DIFF_EDIT_LENGTH = 20_000;
const LARGE_WRITE_PREVIEW_CHARS = 6_000;

export interface FileSnapshot {
  exists: boolean;
  content: string;
  size: number;
  mode: number;
  uid?: number;
  gid?: number;
  mtimeMs?: number;
  hash: string;
}

export interface WritePreview {
  diff: string;
  abbreviated: boolean;
}

/** One place a file tool can run: the local workspace or one target host. */
export interface FileTarget {
  /** Host name, or `local` for the workspace. */
  readonly host: string;
  readonly scope: 'local' | 'remote';
  read(path: string, maxBytes: number, offset?: number): Promise<RemoteFileInfo>;
  /** Content and metadata the operator approves a write against; a missing file is empty. */
  snapshot(path: string): Promise<FileSnapshot>;
  preview(path: string, oldText: string, newText: string): WritePreview;
  writeSensitivity(path: string): PathSensitivity;
  writeAtomic(
    path: string,
    content: string,
    options: { mode: number; previous: FileSnapshot },
  ): Promise<{ backupPath?: string }>;
}

function lineCount(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) count++;
  }
  return count;
}

function previewText(text: string): string {
  if (text.length <= LARGE_WRITE_PREVIEW_CHARS) return text;
  const headSize = Math.floor(LARGE_WRITE_PREVIEW_CHARS * 0.75);
  const tailSize = LARGE_WRITE_PREVIEW_CHARS - headSize;
  return `${text.slice(0, headSize)}\n… [preview truncated: ${text.length - LARGE_WRITE_PREVIEW_CHARS} characters not shown] …\n${text.slice(-tailSize)}`;
}

export function isMissingFileError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 2 || code === 'ENOENT' || code === 'NO_SUCH_FILE') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /no such file|not found/i.test(message);
}

/**
 * Build the approval preview for a write. Normal writes get a real unified
 * diff; very large or very different files get a bounded summary instead so a
 * pathological diff cannot freeze the TUI or the agent loop.
 */
export function buildWritePreview(
  oldText: string,
  newText: string,
  host: string,
  path: string,
): WritePreview {
  return writePreview(`/remote/${host}${path}`, `${path} (${host})`, oldText, newText);
}

/** Local workspace write preview, with the same limits and fallback as a remote one. */
export function localWritePreview(path: string, previous: string, next: string): WritePreview {
  return writePreview(`/${path}`, path, previous, next);
}

function writePreview(
  label: string,
  subject: string,
  oldText: string,
  newText: string,
): WritePreview {
  if (oldText.length <= MAX_DIFF_INPUT_CHARS && newText.length <= MAX_DIFF_INPUT_CHARS) {
    const diff = unifiedDiff({
      oldLabel: `${label} (current)`,
      newLabel: `${label} (new)`,
      oldText,
      newText,
      timeoutMs: DIFF_TIMEOUT_MS,
      maxEditLength: MAX_DIFF_EDIT_LENGTH,
    });
    if (diff !== undefined) return { diff, abbreviated: false };
  }
  return { diff: largeChangePreview(subject, oldText, newText), abbreviated: true };
}

/** Sizes and a bounded view of both versions, for changes too large to diff. */
function largeChangePreview(subject: string, oldText: string, newText: string): string {
  const oldBytes = Buffer.byteLength(oldText, 'utf8');
  const newBytes = Buffer.byteLength(newText, 'utf8');
  const oldSummary = oldText ? `${lineCount(oldText)} lines, ${oldBytes} bytes` : 'new file';
  return [
    `Large change on ${subject}`,
    `Current: ${oldSummary}`,
    `New: ${lineCount(newText)} lines, ${newBytes} bytes`,
    '',
    'The inline diff was not generated because the change is too large to review in the terminal.',
    'Review the previews below before approving.',
    '',
    '--- current content (preview) ---',
    previewText(oldText) || '(empty)',
    '',
    '--- new content (preview) ---',
    previewText(newText) || '(empty)',
  ].join('\n');
}

/** Path rules for the workspace host; `windows` also understands backslashes. */
export function localPlatform(): 'windows' | 'linux' {
  return process.platform === 'win32' ? 'windows' : 'linux';
}

export function missingFile(): FileSnapshot {
  return { exists: false, content: '', size: 0, mode: 0o644, hash: hashContent('') };
}

export class WorkspaceTarget implements FileTarget {
  readonly host = 'local';
  readonly scope = 'local';

  constructor(private readonly workspace: Workspace) {}

  read(path: string, maxBytes: number, offset = 0): Promise<RemoteFileInfo> {
    return this.workspace.read(path, maxBytes, offset);
  }

  async snapshot(path: string): Promise<FileSnapshot> {
    try {
      const file = await this.workspace.readText(path, WRITE_LIMIT_BYTES);
      return { ...file, exists: true };
    } catch (error) {
      if (isMissingFileError(error)) return missingFile();
      throw error;
    }
  }

  preview(path: string, oldText: string, newText: string): WritePreview {
    return localWritePreview(path, oldText, newText);
  }

  writeSensitivity(path: string): PathSensitivity {
    return classifyWritePath(this.workspace.resolve(path), localPlatform());
  }

  writeAtomic(
    path: string,
    content: string,
    { mode, previous }: { mode: number; previous: FileSnapshot },
  ): Promise<{ backupPath?: string }> {
    return this.workspace.writeAtomic(path, content, {
      mode,
      expected: { exists: previous.exists, hash: previous.hash },
    });
  }
}

export class HostTarget implements FileTarget {
  readonly scope = 'remote';

  constructor(
    private readonly runtime: ToolRuntime,
    readonly host: string,
    /** Read and replace files as root. Set only for calls that asked for sudo. */
    private readonly sudo = false,
  ) {}

  /** Run one file operation as root, and forget a password that sudo refused. */
  private async withSudo<T>(run: (access: SudoAccess) => Promise<T>): Promise<T> {
    const { sudo } = this.runtime.options;
    const access = await sudo.access(this.host);
    try {
      return await run(access);
    } catch (error) {
      if (isSudoPasswordError((error as Error).message)) sudo.clear(this.host);
      throw error;
    }
  }

  private async snapshotWithSudo(path: string): Promise<FileSnapshot> {
    const { sessions, config } = this.runtime.options;
    const file = await this.withSudo((access) => {
      if (!sessions.readFileWithSudo) throw new Error('This transport does not support file access with sudo.');
      return sessions.readFileWithSudo(this.host, path, WRITE_LIMIT_BYTES, access, config.commandTimeoutMs);
    });
    if (!file) return missingFile();
    return { ...file, exists: true, mode: file.mode ?? 0o644, hash: hashContent(file.content) };
  }

  read(path: string, maxBytes: number, offset = 0): Promise<RemoteFileInfo> {
    return this.runtime.options.sessions.readFile(
      this.host,
      path,
      maxBytes,
      this.runtime.options.config.commandTimeoutMs,
      offset,
    );
  }

  async snapshot(path: string): Promise<FileSnapshot> {
    if (this.sudo) return this.snapshotWithSudo(path);
    try {
      const file = await this.read(path, WRITE_LIMIT_BYTES);
      if (file.truncated) {
        throw new Error(
          `existing file is larger than the ${WRITE_LIMIT_BYTES}-byte write limit; refusing to overwrite truncated content`,
        );
      }
      return {
        exists: true,
        content: file.content,
        size: file.size,
        mode: (file.mode ?? 0o644) & 0o777,
        ...(file.uid !== undefined ? { uid: file.uid } : {}),
        ...(file.gid !== undefined ? { gid: file.gid } : {}),
        ...(file.mtimeMs !== undefined ? { mtimeMs: file.mtimeMs } : {}),
        hash: hashContent(file.content),
      };
    } catch (error) {
      if (isMissingFileError(error)) return missingFile();
      throw error;
    }
  }

  preview(path: string, oldText: string, newText: string): WritePreview {
    return buildWritePreview(oldText, newText, this.host, path);
  }

  writeSensitivity(path: string): PathSensitivity {
    return classifyWritePath(path, this.runtime.options.targets.profile(this.host).platform);
  }

  writeAtomic(
    path: string,
    content: string,
    { mode, previous }: { mode: number; previous: FileSnapshot },
  ): Promise<{ backupPath?: string }> {
    const { content: _approved, ...expected } = previous;
    const write = (sudo?: SudoAccess): Promise<{ backupPath?: string }> =>
      this.runtime.options.sessions.writeFileAtomic(this.host, path, content, {
        mode,
        expected,
        backup: previous.exists,
        timeoutMs: this.runtime.options.config.commandTimeoutMs,
        ...(sudo ? { sudo } : {}),
      });
    return this.sudo ? this.withSudo(write) : write();
  }
}
