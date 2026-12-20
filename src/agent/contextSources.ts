import fs from 'node:fs/promises';
import path from 'node:path';
import { configDir } from '../util/paths.js';
import { Redactor } from '../safety/redaction.js';
import {
  CONTEXT_LIMITS,
  type ContextDocument,
  type ContextScope,
  type ContextSources,
  emptyContextSources,
} from '../schema/context.js';

export interface ContextSourceOptions {
  /** Launch workspace root; its `AGENTS.md` and `.opsh/skills` apply when set. */
  workspaceRoot?: string;
  /** Override the user config directory (tests). Defaults to `configDir()`. */
  userConfigDir?: string;
  /** Redacts secrets before guidance reaches a model request or report. */
  redactor?: Redactor;
}

interface LoadedFile {
  content: string;
  chars: number;
  bytes: number;
  truncated: boolean;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

/**
 * Read one regular, non-symlink text file up to `maxChars`. Missing files are
 * normal; symlinks and unreadable entries produce a warning and are skipped so
 * a workspace file cannot pull in content from outside the launch directory.
 */
async function readBoundedFile(
  file: string,
  maxChars: number,
  label: string,
  redactor: Redactor,
  warnings: string[],
): Promise<LoadedFile | undefined> {
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    warnings.push(`${label}: could not inspect ${file}: ${(error as Error).message}`);
    return undefined;
  }
  if (stat.isSymbolicLink()) {
    warnings.push(`${label}: ignored symlink ${file}`);
    return undefined;
  }
  if (!stat.isFile()) {
    warnings.push(`${label}: ignored non-regular file ${file}`);
    return undefined;
  }
  const maxBytes = Math.max(1, maxChars * 4);
  const toRead = Math.min(stat.size, maxBytes);
  let buffer: Buffer;
  try {
    const handle = await fs.open(file, 'r');
    try {
      buffer = Buffer.alloc(toRead);
      const { bytesRead } = await handle.read(buffer, 0, toRead, 0);
      buffer = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch (error) {
    warnings.push(`${label}: could not read ${file}: ${(error as Error).message}`);
    return undefined;
  }
  const redacted = redactor.redact(buffer.toString('utf8'));
  let truncated = stat.size > buffer.length || redacted.length > maxChars;
  let content = redacted;
  if (content.length > maxChars) {
    content = content.slice(0, maxChars);
    truncated = true;
  }
  if (truncated) content = `${content}\n\n[opsh: ${label} truncated at ${maxChars} characters]`;
  return {
    content,
    chars: content.length,
    bytes: stat.size,
    truncated,
  };
}

async function loadAgentsDocument(
  scope: ContextScope,
  file: string,
  redactor: Redactor,
  warnings: string[],
): Promise<ContextDocument | undefined> {
  const loaded = await readBoundedFile(file, CONTEXT_LIMITS.agentsFileChars, 'AGENTS.md', redactor, warnings);
  if (!loaded) return undefined;
  return {
    kind: 'agents',
    scope,
    path: file,
    ...loaded,
  };
}

/**
 * Load layered user and project guidance for one task. Currently this loads
 * `AGENTS.md`; skills are discovered in the same module's catalog path.
 */
export async function loadContextSources(options: ContextSourceOptions = {}): Promise<ContextSources> {
  const sources = emptyContextSources();
  const redactor = options.redactor ?? new Redactor();
  const userDir = options.userConfigDir ?? configDir();
  const candidates: Array<{ scope: ContextScope; file: string }> = [
    { scope: 'user', file: path.join(userDir, 'AGENTS.md') },
  ];
  if (options.workspaceRoot) {
    candidates.push({
      scope: 'project',
      file: path.join(options.workspaceRoot, 'AGENTS.md'),
    });
  }
  for (const candidate of candidates) {
    const document = await loadAgentsDocument(
      candidate.scope,
      candidate.file,
      redactor,
      sources.warnings,
    );
    if (document) sources.instructions.push(document);
  }
  return sources;
}
