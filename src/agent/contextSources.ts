import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { configDir } from '../util/paths.js';
import { loadInstalledPackages } from '../config/packages.js';
import { Redactor } from '../safety/redaction.js';
import {
  CONTEXT_LIMITS,
  type ContextDocument,
  type ContextScope,
  type ContextSources,
  type SkillDefinition,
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

export interface LoadedFile {
  content: string;
  chars: number;
  bytes: number;
  truncated: boolean;
}

const MAX_SKILL_SCAN_DEPTH = 4;
const SKIPPED_SKILL_DIRS = new Set(['node_modules', '.git', '.opsh', '.cache']);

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
export async function readBoundedFile(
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

export function splitFrontmatter(source: string): { data: Record<string, unknown>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { data: {}, body: source.trim() };
  const parsed: unknown = YAML.parse(match[1] ?? '');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('frontmatter must be a YAML mapping');
  }
  return {
    data: parsed as Record<string, unknown>,
    body: source.slice(match[0].length).trim(),
  };
}

interface DiscoveredSkill {
  id: string;
  scope: ContextScope;
  directory: string;
  file: string;
}

async function discoverSkillDirs(
  root: string,
  scope: ContextScope,
  warnings: string[],
): Promise<DiscoveredSkill[]> {
  let rootStat;
  try {
    rootStat = await fs.lstat(root);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    warnings.push(`skills: could not inspect ${root}: ${(error as Error).message}`);
    return [];
  }
  if (rootStat.isSymbolicLink()) {
    warnings.push(`skills: ignored symlink ${root}`);
    return [];
  }
  if (!rootStat.isDirectory()) return [];

  const found: DiscoveredSkill[] = [];
  const seen = new Set<string>();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch (error) {
      warnings.push(`skills: could not read ${current.dir}: ${(error as Error).message}`);
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || SKIPPED_SKILL_DIRS.has(entry.name)) continue;
      const dir = path.join(current.dir, entry.name);
      if (await hasSkillFile(dir)) {
        const id = entry.name;
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
          warnings.push(`skills: ignored "${dir}" because "${id}" is not a valid id`);
          continue;
        }
        if (seen.has(id)) {
          warnings.push(`skills: ignored duplicate skill "${id}" at ${dir}`);
          continue;
        }
        seen.add(id);
        found.push({ id, scope, directory: dir, file: path.join(dir, 'SKILL.md') });
        continue;
      }
      if (current.depth + 1 < MAX_SKILL_SCAN_DEPTH) {
        queue.push({ dir, depth: current.depth + 1 });
      }
    }
  }
  return found;
}

async function hasSkillFile(dir: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(path.join(dir, 'SKILL.md'));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function loadSkill(
  discovered: DiscoveredSkill,
  redactor: Redactor,
  warnings: string[],
  packageName?: string,
): Promise<SkillDefinition | undefined> {
  const loaded = await readBoundedFile(
    discovered.file,
    CONTEXT_LIMITS.skillFileChars,
    `skill ${discovered.id}`,
    redactor,
    warnings,
  );
  if (!loaded) return undefined;
  let parsed: { data: Record<string, unknown>; body: string };
  try {
    parsed = splitFrontmatter(loaded.content);
  } catch (error) {
    warnings.push(`skills: ignored "${discovered.id}" (${discovered.file}): ${(error as Error).message}`);
    return undefined;
  }
  const description = typeof parsed.data.description === 'string' ? parsed.data.description.trim() : '';
  if (!description) {
    warnings.push(`skills: ignored "${discovered.id}" (${discovered.file}): missing description`);
    return undefined;
  }
  if (!parsed.body) {
    warnings.push(`skills: ignored "${discovered.id}" (${discovered.file}): empty skill body`);
    return undefined;
  }
  const name = typeof parsed.data.name === 'string' && parsed.data.name.trim()
    ? parsed.data.name.trim()
    : discovered.id;
  let root: string;
  try {
    root = await fs.realpath(discovered.directory);
  } catch (error) {
    warnings.push(`skills: ignored "${discovered.id}" (${discovered.file}): ${(error as Error).message}`);
    return undefined;
  }
  const body = redactor.redact(parsed.body);
  return {
    id: discovered.id,
    name,
    description: redactor.redact(description),
    scope: discovered.scope,
    ...(packageName ? { packageName } : {}),
    path: discovered.file,
    root,
    body,
    chars: body.length,
    bytes: loaded.bytes,
    truncated: loaded.truncated,
  };
}

async function loadSkills(
  options: ContextSourceOptions,
  redactor: Redactor,
  warnings: string[],
): Promise<SkillDefinition[]> {
  const userDir = options.userConfigDir ?? configDir();
  const loadedPackages = await loadInstalledPackages({
    cwd: options.workspaceRoot ?? process.cwd(),
    ...(options.userConfigDir ? { userConfigDir: options.userConfigDir } : {}),
  });
  warnings.push(...loadedPackages.warnings);
  const packages = loadedPackages.packages.filter(
    (entry) => entry.scope === 'user' || Boolean(options.workspaceRoot),
  );
  const roots: Array<{ scope: ContextScope; dir: string; packageName?: string }> = [
    ...packages
      .filter((entry) => entry.scope === 'user')
      .flatMap((entry) =>
        entry.resources.skills.map((dir) => ({
          scope: 'user' as const,
          dir,
          packageName: entry.name,
        })),
      ),
    { scope: 'user', dir: path.join(userDir, 'skills') },
  ];
  if (options.workspaceRoot) {
    roots.push(
      ...packages
        .filter((entry) => entry.scope === 'project')
        .flatMap((entry) =>
          entry.resources.skills.map((dir) => ({
            scope: 'project' as const,
            dir,
            packageName: entry.name,
          })),
        ),
      {
        scope: 'project',
        dir: path.join(options.workspaceRoot, '.opsh', 'skills'),
      },
    );
  }
  const byId = new Map<string, SkillDefinition>();
  for (const root of roots) {
    const discovered = await discoverSkillDirs(root.dir, root.scope, warnings);
    for (const entry of discovered) {
      const skill = await loadSkill(entry, redactor, warnings, root.packageName);
      if (!skill) continue;
      // Later roots win: local config beats packages within a scope, and
      // project entries beat user entries.
      byId.set(skill.id, skill);
    }
  }
  const skills = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (skills.length > CONTEXT_LIMITS.skills) {
    warnings.push(
      `skills: only the first ${CONTEXT_LIMITS.skills} of ${skills.length} skills are available`,
    );
    return skills.slice(0, CONTEXT_LIMITS.skills);
  }
  return skills;
}

/** Load layered user and project guidance and skill definitions for one task. */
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
  sources.skills = await loadSkills(options, redactor, sources.warnings);
  return sources;
}
