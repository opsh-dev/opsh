import type { Workspace } from '../../core/workspace.js';
import type { CommandApprovalResult } from '../../safety/approval.js';
import { hashContent, unifiedDiff } from './diff.js';

/** Above this input size the inline diff is replaced with a bounded preview. */
export const MAX_DIFF_INPUT_CHARS = 200_000;
export const WRITE_LIMIT_BYTES = 1024 * 1024;
const DIFF_TIMEOUT_MS = 500;
const MAX_DIFF_EDIT_LENGTH = 20_000;
const LARGE_WRITE_PREVIEW_CHARS = 6_000;
const LOCAL_DIFF_CHARS = 20_000;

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

export type FileToolName = 'write_file' | 'edit_file' | 'multi_edit';

export interface FileWriteBackend {
  snapshot(path: string): Promise<FileSnapshot>;
  writeAtomic(
    path: string,
    content: string,
    options: { mode: number; previous: FileSnapshot },
  ): Promise<{ size: number; backupPath?: string }>;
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
  if (oldText.length <= MAX_DIFF_INPUT_CHARS && newText.length <= MAX_DIFF_INPUT_CHARS) {
    const diff = unifiedDiff({
      oldLabel: `/remote/${host}${path} (current)`,
      newLabel: `/remote/${host}${path} (new)`,
      oldText,
      newText,
      timeoutMs: DIFF_TIMEOUT_MS,
      maxEditLength: MAX_DIFF_EDIT_LENGTH,
    });
    if (diff !== undefined) return { diff, abbreviated: false };
  }

  const oldBytes = Buffer.byteLength(oldText, 'utf8');
  const newBytes = Buffer.byteLength(newText, 'utf8');
  const oldSummary = oldText ? `${lineCount(oldText)} lines, ${oldBytes} bytes` : 'new file';
  const summary = [
    `Large change on ${path} (${host})`,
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
    previewText(newText),
  ].join('\n');
  return { diff: summary, abbreviated: true };
}

/** Local workspace write preview, bounded for the approval dialog. */
export function localWritePreview(
  path: string,
  previous: string,
  next: string,
): WritePreview {
  const diff = unifiedDiff({
    oldLabel: `/${path} (current)`,
    newLabel: `/${path} (new)`,
    oldText: previous,
    newText: next,
    timeoutMs: DIFF_TIMEOUT_MS,
    maxEditLength: LOCAL_DIFF_CHARS,
  });
  const text = diff ?? 'No inline diff available; review the new content before approving.';
  const abbreviated = text.length > LOCAL_DIFF_CHARS;
  return {
    diff: abbreviated ? `${text.slice(0, LOCAL_DIFF_CHARS)}\n… diff truncated` : text,
    abbreviated,
  };
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  for (;;) {
    const found = text.indexOf(needle, index);
    if (found < 0) return count;
    count += 1;
    index = found + needle.length;
  }
}

export function applyTextEdit(
  content: string,
  oldText: string,
  newText: string,
  replaceAll = false,
): { ok: true; content: string } | { ok: false; error: string } {
  const matches = countOccurrences(content, oldText);
  if (matches === 0) return { ok: false, error: 'old_text was not found' };
  if (!replaceAll && matches !== 1) {
    return {
      ok: false,
      error: `old_text must match exactly once; found ${matches} matches. Set replace_all true to replace every occurrence`,
    };
  }
  const index = content.indexOf(oldText);
  return {
    ok: true,
    content: replaceAll
      ? content.split(oldText).join(newText)
      : `${content.slice(0, index)}${newText}${content.slice(index + oldText.length)}`,
  };
}

/** Local workspace backend used by the shared write flow. */
export class WorkspaceFileBackend implements FileWriteBackend {
  constructor(private readonly workspace: Workspace) {}

  async snapshot(path: string): Promise<FileSnapshot> {
    try {
      const file = await this.workspace.readText(path, WRITE_LIMIT_BYTES);
      return {
        exists: true,
        content: file.content,
        size: file.size,
        mode: file.mode,
        ...(file.mtimeMs !== undefined ? { mtimeMs: file.mtimeMs } : {}),
        hash: file.hash,
      };
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
      const empty = '';
      return {
        exists: false,
        content: empty,
        size: 0,
        mode: 0o644,
        hash: hashContent(empty),
      };
    }
  }

  async writeAtomic(
    path: string,
    content: string,
    options: { mode: number; previous: FileSnapshot },
  ): Promise<{ size: number; backupPath?: string }> {
    const written = await this.workspace.writeAtomic(path, content, {
      mode: options.mode,
      expected: { exists: options.previous.exists, hash: options.previous.hash },
    });
    return {
      size: written.size,
      ...(written.backupPath ? { backupPath: written.backupPath } : {}),
    };
  }
}

export interface FileWriteOperation {
  tool: FileToolName;
  path: string;
  content: string;
  mode: number;
  previous: FileSnapshot;
  preview: WritePreview;
  approve: () => Promise<CommandApprovalResult>;
  onDenied: (approval: CommandApprovalResult) => Promise<void>;
  onWritten: (written: { size: number; backupPath?: string }, approval: CommandApprovalResult) => Promise<void>;
}

export type FileWriteOutcome =
  | { approved: false; approval: CommandApprovalResult }
  | {
      approved: true;
      approval: CommandApprovalResult;
      written: { size: number; backupPath?: string };
    };

/**
 * Shared create/edit approval and atomic-write flow. Policy, approval, and
 * audit stay in the caller; the backend supplies only snapshot and write.
 */
export async function executeFileWrite(
  backend: FileWriteBackend,
  operation: FileWriteOperation,
): Promise<FileWriteOutcome> {
  const approval = await operation.approve();
  if (!approval.approved) {
    await operation.onDenied(approval);
    return { approved: false, approval };
  }
  const written = await backend.writeAtomic(operation.path, operation.content, {
    mode: operation.mode,
    previous: operation.previous,
  });
  await operation.onWritten(written, approval);
  return { approved: true, approval, written };
}
