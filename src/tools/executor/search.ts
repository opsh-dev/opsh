import type { TargetPlatform } from '../../config/types.js';
import type { ExecResult } from '../../core/types.js';
import type { Workspace } from '../../core/workspace.js';
import { classifyReadPath } from '../../safety/paths.js';
import { auditTool } from './audit.js';
import { runCommand } from './commands.js';
import { localPlatform } from './fileOps.js';
import { localToolResult, sftpResult } from './results.js';
import type { ToolRuntime } from './runtime.js';
import { openFileScope, textInput } from './scope.js';
import type { ToolContext, ToolResult } from './types.js';

/** Shared bounds for local and remote search. */
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_FILES = 1_000;
const MAX_SEARCH_BYTES = 1_048_576;
const MAX_SEARCH_DEPTH = 8;
const MAX_SEARCH_LINE = 300;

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

function isIgnoredDirectory(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRECTORIES.has(name);
}

function searchLimit(value: unknown): number {
  const requested =
    typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : MAX_SEARCH_RESULTS;
  return Math.min(MAX_SEARCH_RESULTS, Math.max(1, requested));
}

function escapeRegExpChar(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

/** Translate the common glob syntax used by models into a path regex. */
function globToRegExp(pattern: string): RegExp {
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

function matchGlob(path: string, pattern: string): boolean {
  const candidate = pattern.includes('/') ? path : (path.split('/').pop() ?? path);
  return globToRegExp(pattern).test(candidate);
}


/**
 * A search root and a pattern often both name the same directory, for example
 * a root and a pattern that repeats it. Candidates are relative to the
 * root, so strip a matching root prefix from the pattern.
 */
function normalizeSearchPattern(pattern: string, root: string): string {
  const cleanRoot = root.replace(/^\.\/+/, '').replace(/\/+$/, '');
  const cleanPattern = pattern.replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!cleanRoot) return cleanPattern;
  if (cleanPattern === cleanRoot) return '*';
  return cleanPattern.startsWith(`${cleanRoot}/`)
    ? cleanPattern.slice(cleanRoot.length + 1)
    : cleanPattern;
}

function compileSearchPattern(
  pattern: string,
  literal: boolean,
  caseSensitive: boolean,
): RegExp {
  const source = literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern;
  return new RegExp(source, caseSensitive ? '' : 'i');
}

interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

function clipLine(line: string): string {
  return line.length > MAX_SEARCH_LINE ? `${line.slice(0, MAX_SEARCH_LINE)}…` : line;
}

function findMatches(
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
      text: clipLine(line),
    });
  }
  return matches;
}

function formatGrep(
  matches: readonly GrepMatch[],
  options: {
    truncated?: boolean;
    skippedSensitive?: number;
    truncatedFiles?: number;
  } = {},
): string {
  const files = new Set(matches.map((match) => match.path)).size;
  const lines =
    matches.length === 0
      ? ['No matches found']
      : [`Found ${matches.length} matches in ${files} files`];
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

function formatGlob(paths: readonly string[], truncated: boolean): string {
  if (paths.length === 0) return 'No files found';
  const lines = [...paths];
  if (truncated) {
    lines.push('', '(Results are truncated; narrow the pattern or path.)');
  }
  return lines.join('\n');
}

/** One validated glob or grep call. */
interface SearchQuery {
  tool: 'grep' | 'glob';
  root: string;
  /** As sent by the model, for the target's own grep. */
  pattern: string;
  include: string;
  limit: number;
  literal: boolean;
  caseSensitive: boolean;
  /** Tests a relative path against the glob pattern and the include filter. */
  matchesPath(relative: string): boolean;
  /** Content matcher of a grep. */
  content: RegExp;
}

interface SearchFile {
  /** Path the backend can open. */
  path: string;
  /** Path shown to the model and matched against patterns. */
  relative: string;
}

interface SearchSource {
  files: SearchFile[];
  /** The walk stopped early, so some files were never considered. */
  truncated: boolean;
}

interface SearchReport {
  count: number;
  text: string;
}

function parseSearch(tool: 'grep' | 'glob', input: Record<string, unknown>): SearchQuery {
  const root = operandPath(textInput(input, 'path') || '.');
  const pattern = textInput(input, 'pattern');
  const include = normalizeSearchPattern(textInput(input, 'include'), root);
  const literal = input.literal === true;
  const caseSensitive = input.caseSensitive !== false;
  const glob = tool === 'glob' ? normalizeSearchPattern(pattern, root) : '';
  return {
    tool,
    root,
    pattern,
    include,
    limit: searchLimit(input.limit),
    literal,
    caseSensitive,
    matchesPath: (relative) =>
      (!include || matchGlob(relative, include)) && (!glob || matchGlob(relative, glob)),
    content: compileSearchPattern(pattern, literal || tool === 'glob', caseSensitive),
  };
}

/** Audited description of a search, including every option that changes what it reads. */
function searchCommand(tool: 'grep' | 'glob', input: Record<string, unknown>): string {
  const include = textInput(input, 'include');
  return [
    tool,
    textInput(input, 'pattern'),
    textInput(input, 'path'),
    ...(include ? [`include=${include}`] : []),
    ...(tool === 'grep' && input.literal === true ? ['literal'] : []),
    ...(tool === 'grep' && input.caseSensitive === false ? ['ignore-case'] : []),
  ]
    .filter(Boolean)
    .join(' ');
}

function globSource(query: SearchQuery, source: SearchSource): SearchReport {
  const paths = source.files.map((file) => file.relative).filter((path) => query.matchesPath(path));
  const shown = paths.slice(0, query.limit);
  return {
    count: shown.length,
    text: formatGlob(shown, source.truncated || paths.length > shown.length),
  };
}

/** Search file contents one by one, for backends without a trusted grep. */
async function grepSource(
  query: SearchQuery,
  source: SearchSource,
  backend: {
    platform: TargetPlatform | undefined;
    read(path: string): Promise<{ content: string; truncated: boolean }>;
  },
): Promise<SearchReport> {
  const matches: GrepMatch[] = [];
  let skippedSensitive = 0;
  let truncatedFiles = 0;
  for (const file of source.files) {
    // One match over the limit proves that the result is cut.
    if (matches.length > query.limit) break;
    if (!query.matchesPath(file.relative)) continue;
    if (classifyReadPath(file.path, backend.platform) === 'sensitive') {
      skippedSensitive++;
      continue;
    }
    const data = await backend.read(file.path);
    if (data.truncated) truncatedFiles++;
    if (data.content.includes('\u0000')) continue;
    matches.push(
      ...findMatches(file.relative, data.content, query.content, query.limit + 1 - matches.length),
    );
  }
  const shown = matches.slice(0, query.limit);
  return {
    count: shown.length,
    text: formatGrep(shown, {
      truncated: source.truncated || matches.length > shown.length,
      skippedSensitive,
      truncatedFiles,
    }),
  };
}

function workspaceSource(workspace: Workspace, root: string): SearchSource {
  const prefix = workspace.relative(workspace.resolve(root));
  const files: SearchFile[] = [];
  for (const entry of workspace.listTreeSync({ fresh: true })) {
    if (entry.type !== 'file') continue;
    const inside = prefix === '.' || entry.path === prefix || entry.path.startsWith(`${prefix}/`);
    if (!inside) continue;
    const relative =
      prefix === '.'
        ? entry.path
        : entry.path === prefix
          ? entry.path.split('/').pop()!
          : entry.path.slice(prefix.length + 1);
    files.push({ path: entry.path, relative });
  }
  return { files: files.slice(0, MAX_SEARCH_FILES), truncated: files.length > MAX_SEARCH_FILES };
}

async function searchWorkspace(
  runtime: ToolRuntime,
  context: ToolContext,
  workspace: Workspace,
  query: SearchQuery,
  command: string,
): Promise<ToolResult> {
  const started = Date.now();
  const source = workspaceSource(workspace, query.root);
  const report =
    query.tool === 'glob'
      ? globSource(query, source)
      : await grepSource(
          query,
          { ...source, files: source.files.map((file) => ({ ...file, path: workspace.resolve(file.path) })) },
          {
            platform: localPlatform(),
            read: (path) => workspace.read(workspace.relative(path), MAX_SEARCH_BYTES),
          },
        );
  await auditTool(runtime, context, {
    host: 'local',
    scope: 'local',
    command,
    risk: 'read-only',
    exitCode: 0,
    durationMs: Date.now() - started,
    action: 'read',
    decision: 'allow',
    path: query.root,
    policyRule: 'read.allow',
    capabilities: ['read'],
  });
  const found = query.tool === 'glob' ? 'files' : 'matches';
  return localToolResult(
    query.tool,
    report.count > 0 ? `Found ${report.count} ${found}` : `No ${found} found`,
    runtime.options.redactor.redact(report.text),
    started,
  );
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
): Promise<SearchSource> {
  const files: SearchFile[] = [];
  const pending: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }];
  let truncated = false;
  for (let cursor = 0; cursor < pending.length; cursor++) {
    if (files.length >= MAX_SEARCH_FILES) {
      truncated = true;
      break;
    }
    const current = pending[cursor]!;
    const entries = await runtime.options.sessions.listDirectory!(host, current.directory, timeoutMs);
    for (const entry of entries) {
      if (entry.isSymbolicLink || entry.name === '.' || entry.name === '..') continue;
      const child = joinRemote(current.directory, entry.name);
      if (entry.isDirectory) {
        if (current.depth >= MAX_SEARCH_DEPTH || isIgnoredDirectory(entry.name)) continue;
        pending.push({ directory: child, depth: current.depth + 1 });
        continue;
      }
      if (entry.name.startsWith('.')) continue;
      files.push({ path: child, relative: relativeRemote(child, root) });
      if (files.length >= MAX_SEARCH_FILES) {
        truncated = true;
        break;
      }
    }
  }
  return { files, truncated };
}

function relativeRemote(file: string, root: string): string {
  const clean = root.replace(/\/+$/, '');
  if (clean === '.') return file.replace(/^\.\//, '');
  return file.startsWith(`${clean}/`) ? file.slice(clean.length + 1) : file;
}

/**
 * Keep a search root an operand. Quoting does not stop `find` or `grep` from
 * reading a leading `-` as an option, and `find -delete` removes files.
 */
function operandPath(value: string): string {
  return value.startsWith('-') ? `./${value}` : value;
}

/** Single-quote a POSIX shell argument. Linux-native search only. */
function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Cheap prefilter so common secret files are not opened and do not use up the
 * line limit. It is not the safety rule: `classifyReadPath` decides per file
 * on the results.
 */
const NATIVE_EXCLUDES = [
  '--exclude-dir=.git',
  '--exclude-dir=.hg',
  '--exclude-dir=.svn',
  '--exclude-dir=.next',
  '--exclude-dir=.cache',
  '--exclude-dir=node_modules',
  '--exclude-dir=dist',
  '--exclude-dir=build',
  '--exclude-dir=out',
  '--exclude-dir=target',
  '--exclude-dir=vendor',
  '--exclude-dir=coverage',
  '--exclude-dir=.ssh',
  '--exclude=id_*',
  '--exclude=*.pem',
  '--exclude=*.key',
  '--exclude=*.p12',
  '--exclude=*.pfx',
  '--exclude=.env',
  '--exclude=.env.*',
  '--exclude=ssh_host_*_key',
  '--exclude=credentials',
  '--exclude=credentials.*',
  '--exclude=secret',
  '--exclude=secret.*',
  '--exclude=secrets*',
  '--exclude=token',
  '--exclude=token.*',
  '--exclude=tokens*',
  '--exclude=shadow',
  '--exclude=gshadow',
  '--exclude=sudoers',
  '--exclude-dir=sudoers.d',
  '--exclude=authorized_keys',
  '--exclude=master.passwd',
  '--exclude=passwd.edit',
  '--exclude=environ',
  '--exclude=kcore',
];

function nativeGlobCommand(query: SearchQuery): string {
  return `find ${quotePosix(query.root)} -maxdepth ${MAX_SEARCH_DEPTH} -type f 2>/dev/null | head -n ${MAX_SEARCH_FILES + 1}`;
}

function nativeGrepCommand(query: SearchQuery): string {
  // grep filters names only, without braces, so pass it just the last segment
  // when that is safe; `matchesPath` applies the real filter to the results.
  const name = query.include.split('/').pop()!;
  const grep = [
    'grep',
    '-r',
    '-n',
    '-I',
    // Always print the file name, ended by NUL, so each line maps to one path.
    '-H',
    '-Z',
    '-m',
    String(query.limit + 1),
    // PCRE accepts the JavaScript syntax the other backends use.
    query.literal ? '-F' : '-P',
    ...(query.caseSensitive ? [] : ['-i']),
    ...(name && !name.includes('{') ? [`--include=${quotePosix(name)}`] : []),
    ...NATIVE_EXCLUDES,
    '-e',
    quotePosix(query.pattern),
  ].join(' ');
  // The pipe hides grep's own status, so first check on an empty file that this
  // grep accepts every option and the pattern. 127 selects the SFTP walker.
  return `${grep} /dev/null >/dev/null 2>&1; [ $? -le 1 ] || exit 127; ${grep} ${quotePosix(query.root)} 2>/dev/null | head -n ${MAX_SEARCH_FILES + 1}`;
}

/**
 * Linux targets search with their own find/grep. Returns undefined when the
 * target cannot, and the caller falls back to the SFTP walker.
 */
async function nativeSearch(
  runtime: ToolRuntime,
  host: string,
  context: ToolContext,
  query: SearchQuery,
): Promise<ExecResult | undefined> {
  const { sessions, targets, config } = runtime.options;
  const profile = targets.profile(host);
  if (!profile.resolved || profile.platform !== 'linux' || !profile.supportsExec) return undefined;
  const command = query.tool === 'glob' ? nativeGlobCommand(query) : nativeGrepCommand(query);
  const exec = await sessions.exec(host, command, {
    timeoutMs: config.commandTimeoutMs,
    signal: context.signal,
    ...(config.maxCaptureBytes ? { maxCaptureBytes: config.maxCaptureBytes } : {}),
  });
  if (exec.exitCode !== 0 && !exec.timedOut) return undefined;
  const lines = exec.stdout.split(/\r?\n/).filter(Boolean);
  const truncated = lines.length > MAX_SEARCH_FILES || exec.stdoutTruncated === true || exec.timedOut;

  if (query.tool === 'glob') {
    const files = lines
      .slice(0, MAX_SEARCH_FILES)
      .map((path) => ({ path, relative: relativeRemote(path, query.root) }))
      .filter(
        ({ relative }) =>
          !relative.split('/').some((part) => part === '..' || isIgnoredDirectory(part)),
      );
    return { ...exec, stdout: globSource(query, { files, truncated }).text, stderr: '' };
  }

  const matches: GrepMatch[] = [];
  const sensitive = new Set<string>();
  for (const line of lines) {
    const end = line.indexOf('\0');
    // Without a file name the line cannot be classified, so it is not returned.
    if (end < 0) continue;
    const file = line.slice(0, end);
    const relative = relativeRemote(file, query.root);
    if (!query.matchesPath(relative)) continue;
    if (classifyReadPath(file, profile.platform) === 'sensitive') {
      sensitive.add(file);
      continue;
    }
    const colon = line.indexOf(':', end);
    matches.push({
      path: relative,
      line: Number(line.slice(end + 1, colon)),
      text: clipLine(line.slice(colon + 1)),
    });
  }
  return {
    ...exec,
    stdout: formatGrep(matches.slice(0, query.limit), {
      truncated: truncated || matches.length > query.limit,
      skippedSensitive: sensitive.size,
    }),
    stderr: '',
  };
}

async function searchHost(
  runtime: ToolRuntime,
  host: string,
  context: ToolContext,
  query: SearchQuery,
): Promise<ExecResult> {
  const started = Date.now();
  const native = await nativeSearch(runtime, host, context, query);
  if (native) return native;
  const { sessions, targets, config } = runtime.options;
  const source = await collectRemoteFiles(runtime, host, query.root, config.commandTimeoutMs);
  const report =
    query.tool === 'glob'
      ? globSource(query, source)
      : await grepSource(query, source, {
          platform: targets.profile(host).platform,
          read: (path) =>
            sessions.readFile(host, path, MAX_SEARCH_BYTES, config.commandTimeoutMs, 0),
        });
  return sftpResult(report.text, started);
}

/**
 * Read-only search. The workspace and hosts without a suitable grep are
 * walked file by file; Linux hosts use their native tools. Every path returns
 * the same format and applies the same sensitive-file rules.
 */
async function search(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
  tool: 'grep' | 'glob',
): Promise<ToolResult> {
  const path = textInput(input, 'path') || '.';
  const scope = await openFileScope(runtime, context, input, {
    tool,
    action: 'read',
    verb: 'search',
    capability: 'read',
    path,
  });
  if ('blocked' in scope) return scope.blocked;
  if (!textInput(input, 'pattern')) return scope.refuse('pattern must be a non-empty string');
  const command = searchCommand(tool, input);
  let query: SearchQuery;
  try {
    query = parseSearch(tool, input);
    if (scope.workspace) {
      return await searchWorkspace(runtime, context, scope.workspace, query, command);
    }
  } catch (error) {
    return scope.refuse(runtime.options.redactor.redact((error as Error).message));
  }
  if (!runtime.options.sessions.listDirectory) {
    return scope.refuse('This transport does not support SFTP directory listing.');
  }
  return runCommand(runtime, { hosts: scope.hosts, command }, context, {
    name: tool,
    action: 'read',
    capabilities: ['read'],
    risk: 'read-only',
    reason: tool === 'grep' ? 'Searches file contents.' : 'Searches file paths.',
    path,
    execute: (host) => searchHost(runtime, host, context, query),
  });
}

export function glob(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  return search(runtime, input, context, 'glob');
}

export function grep(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  return search(runtime, input, context, 'grep');
}
