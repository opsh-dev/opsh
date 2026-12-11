import { classifyReadPath } from '../../safety/paths.js';
import { runCommand as runRemoteCommand } from './commands.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult } from './types.js';

/** Shared bounds for local and remote search. */
export const MAX_SEARCH_RESULTS = 200;
export const MAX_SEARCH_FILES = 1_000;
export const MAX_SEARCH_BYTES = 1_048_576;
export const MAX_SEARCH_DEPTH = 8;
export const MAX_SEARCH_LINE = 300;

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.cache',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  'coverage',
]);

export function isIgnoredDirectory(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRECTORIES.has(name);
}

export function searchLimit(value: unknown): number {
  const requested =
    typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : MAX_SEARCH_RESULTS;
  return Math.min(MAX_SEARCH_RESULTS, Math.max(1, requested));
}

function escapeRegExpChar(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

/** Translate the common glob syntax used by models into a path regex. */
export function globToRegExp(pattern: string): RegExp {
  const source = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    if (char === '*') {
      if (source[index + 1] === '*') {
        index++;
        if (source[index + 1] === '/') {
          index++;
          out += '(?:[^/]+/)*';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    if (char === '{') {
      const end = source.indexOf('}', index + 1);
      if (end > index) {
        const alternatives = source
          .slice(index + 1, end)
          .split(',')
          .map((part) => part.split('').map(escapeRegExpChar).join(''));
        out += `(?:${alternatives.join('|')})`;
        index = end;
        continue;
      }
    }
    if (char === '[') {
      const end = source.indexOf(']', index + 1);
      if (end > index) {
        out += source.slice(index, end + 1);
        index = end;
        continue;
      }
    }
    out += escapeRegExpChar(char);
  }
  return new RegExp(`${out}$`);
}

export function matchGlob(path: string, pattern: string): boolean {
  const candidate = pattern.includes('/') ? path : (path.split('/').pop() ?? path);
  return globToRegExp(pattern).test(candidate);
}

export function compileSearchPattern(
  pattern: string,
  literal: boolean,
  caseSensitive: boolean,
): RegExp {
  const source = literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern;
  return new RegExp(source, caseSensitive ? '' : 'i');
}

export interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

export function findMatches(
  path: string,
  content: string,
  pattern: RegExp,
  limit: number,
): GrepMatch[] {
  const matches: GrepMatch[] = [];
  if (!content) return matches;
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length && matches.length < limit; index++) {
    const line = lines[index]!;
    if (!pattern.test(line)) continue;
    matches.push({
      path,
      line: index + 1,
      text: line.length > MAX_SEARCH_LINE ? `${line.slice(0, MAX_SEARCH_LINE)}…` : line,
    });
  }
  return matches;
}

export function formatGrep(
  matches: readonly GrepMatch[],
  options: {
    truncated?: boolean;
    skippedSensitive?: number;
    truncatedFiles?: number;
  } = {},
): string {
  if (matches.length === 0) return 'No matches found';
  const files = new Set(matches.map((match) => match.path)).size;
  const lines = [`Found ${matches.length} matches in ${files} files`];
  let current = '';
  for (const match of matches) {
    if (match.path !== current) {
      current = match.path;
      lines.push(`${match.path}:`);
    }
    lines.push(`  Line ${match.line}: ${match.text}`);
  }
  if (options.truncated) {
    lines.push('', '(Results are truncated; narrow the path, include, or pattern.)');
  }
  if (options.truncatedFiles) {
    lines.push(`(${options.truncatedFiles} large file(s) searched only up to ${MAX_SEARCH_BYTES} bytes.)`);
  }
  if (options.skippedSensitive) {
    lines.push(`(${options.skippedSensitive} sensitive file(s) skipped.)`);
  }
  return lines.join('\n');
}

export function formatGlob(paths: readonly string[], truncated: boolean): string {
  if (paths.length === 0) return 'No files found';
  const lines = [...paths];
  if (truncated) {
    lines.push('', '(Results are truncated; narrow the pattern or path.)');
  }
  return lines.join('\n');
}

function joinRemote(directory: string, name: string): string {
  if (!directory || directory === '.') return name;
  return directory.endsWith('/') ? `${directory}${name}` : `${directory}/${name}`;
}

async function collectRemoteFiles(
  runtime: ToolRuntime,
  host: string,
  root: string,
  timeoutMs: number,
): Promise<{ files: string[]; truncated: boolean }> {
  const sessions = runtime.options.sessions;
  if (!sessions.listDirectory) {
    throw new Error('This transport does not support SFTP directory listing.');
  }
  const files: string[] = [];
  const pending: Array<{ directory: string; depth: number }> = [{ directory: root || '.', depth: 0 }];
  let truncated = false;
  for (let cursor = 0; cursor < pending.length; cursor++) {
    if (files.length >= MAX_SEARCH_FILES) {
      truncated = true;
      break;
    }
    const current = pending[cursor]!;
    const entries = await sessions.listDirectory(host, current.directory, timeoutMs);
    for (const entry of entries) {
      if (entry.isSymbolicLink || entry.name === '.' || entry.name === '..') continue;
      const child = joinRemote(current.directory, entry.name);
      if (entry.isDirectory) {
        if (current.depth >= MAX_SEARCH_DEPTH || isIgnoredDirectory(entry.name)) continue;
        pending.push({ directory: child, depth: current.depth + 1 });
        continue;
      }
      if (entry.name.startsWith('.')) continue;
      files.push(child);
      if (files.length >= MAX_SEARCH_FILES) {
        truncated = true;
        break;
      }
    }
  }
  return { files, truncated };
}

function searchRoot(root: string): string {
  return root.replace(/\/+$/, '');
}

function relativeRemote(file: string, root: string): string {
  const clean = searchRoot(root);
  if (!clean || clean === '.') return file.replace(/^\.\//, '');
  return file.startsWith(`${clean}/`) ? file.slice(clean.length + 1) : file;
}

/**
 * Run a read-only grep or glob over one target host. Recursion and file reads
 * use SFTP, so the search does not depend on the target's shell dialect.
 */
export async function remoteSearch(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
  hosts: string[],
  tool: 'grep' | 'glob',
  command: string,
): Promise<ToolResult> {
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
  const include = typeof input.include === 'string' ? input.include.trim() : '';
  const literal = input.literal === true;
  const caseSensitive = input.caseSensitive !== false;
  const limit = searchLimit(input.limit);
  const root = path || '.';
  const timeoutMs = runtime.options.config.commandTimeoutMs;
  let regex: RegExp | undefined;
  let glob: RegExp | undefined;
  try {
    regex = tool === 'grep' ? compileSearchPattern(pattern, literal, caseSensitive) : undefined;
    glob = tool === 'glob' ? globToRegExp(pattern) : undefined;
  } catch (error) {
    return runtime.blockedResult(tool, hosts, (error as Error).message);
  }

  return runRemoteCommand(runtime, { hosts, command }, context, {
    name: tool,
    action: 'read',
    capabilities: ['read'],
    risk: 'read-only',
    reason:
      tool === 'grep'
        ? 'Searches file contents over SFTP.'
        : 'Searches file paths over SFTP.',
    execute: async (host) => {
      const started = Date.now();
      const walked = await collectRemoteFiles(runtime, host, root, timeoutMs);
      const profile = runtime.options.targets.profile(host);

      if (tool === 'glob') {
        const paths: string[] = [];
        for (const file of walked.files) {
          const relative = relativeRemote(file, root);
          if (include && !matchGlob(relative, include)) continue;
          const candidate = pattern.includes('/')
            ? relative
            : (relative.split('/').pop() ?? relative);
          if (!glob!.test(candidate)) continue;
          paths.push(relative);
          if (paths.length >= limit) break;
        }
        const truncated = walked.truncated || paths.length >= limit;
        return {
          exitCode: 0,
          stdout: formatGlob(paths, truncated),
          stderr: '',
          durationMs: Date.now() - started,
          timedOut: false,
          remoteKilled: false,
        };
      }

      const matches: GrepMatch[] = [];
      let skippedSensitive = 0;
      let truncatedFiles = 0;
      for (const file of walked.files) {
        if (matches.length >= limit) break;
        const relative = relativeRemote(file, root);
        if (include && !matchGlob(relative, include)) continue;
        if (classifyReadPath(file, profile.platform) === 'sensitive') {
          skippedSensitive++;
          continue;
        }
        const data = await runtime.options.sessions.readFile(
          host,
          file,
          MAX_SEARCH_BYTES,
          timeoutMs,
          0,
        );
        if (data.truncated) truncatedFiles++;
        if (data.content.includes('\u0000')) continue;
        matches.push(...findMatches(relative, data.content, regex!, limit - matches.length));
      }
      const truncated = walked.truncated || matches.length >= limit;
      return {
        exitCode: 0,
        stdout: formatGrep(matches, { truncated, skippedSensitive, truncatedFiles }),
        stderr: '',
        durationMs: Date.now() - started,
        timedOut: false,
        remoteKilled: false,
      };
    },
  });
}
