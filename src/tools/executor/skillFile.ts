import fs from 'node:fs/promises';
import path from 'node:path';
import type { Redactor } from '../../safety/redaction.js';
import { CONTEXT_LIMITS, type SkillDefinition } from '../../schema/context.js';

export interface SkillSupportFile {
  path: string;
  content: string;
  chars: number;
  bytes: number;
  truncated: boolean;
}

function within(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Read one supporting file inside a skill directory, refusing traversal and symlinks. */
export async function readSkillSupportFile(
  skill: SkillDefinition,
  relativePath: string,
  redactor: Redactor,
): Promise<SkillSupportFile> {
  const requested = relativePath.trim();
  if (!requested) throw new Error('file must be a non-empty relative path');
  if (requested.includes('\u0000') || path.isAbsolute(requested)) {
    throw new Error(`skill file "${requested}" must be relative to the skill directory`);
  }
  const lexical = path.resolve(skill.root, requested);
  if (!within(skill.root, lexical)) {
    throw new Error(`skill file "${requested}" is outside the skill directory`);
  }
  let lstat;
  try {
    lstat = await fs.lstat(lexical);
  } catch {
    throw new Error(`skill file "${requested}" does not exist`);
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new Error(`skill file "${requested}" is not a regular file`);
  }
  const real = await fs.realpath(lexical);
  if (!within(skill.root, real)) {
    throw new Error(`skill file "${requested}" escapes the skill directory`);
  }
  const maxChars = CONTEXT_LIMITS.skillFileChars;
  const maxBytes = Math.max(1, maxChars * 4);
  const toRead = Math.min(lstat.size, maxBytes);
  const handle = await fs.open(real, 'r');
  let buffer: Buffer;
  try {
    buffer = Buffer.alloc(toRead);
    const { bytesRead } = await handle.read(buffer, 0, toRead, 0);
    buffer = buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  const redacted = redactor.redact(buffer.toString('utf8'));
  let content = redacted;
  let truncated = lstat.size > buffer.length || redacted.length > maxChars;
  if (content.length > maxChars) {
    content = content.slice(0, maxChars);
    truncated = true;
  }
  if (truncated) content = `${content}\n\n[opsh: skill file truncated at ${maxChars} characters]`;
  return {
    path: requested,
    content,
    chars: content.length,
    bytes: lstat.size,
    truncated,
  };
}
