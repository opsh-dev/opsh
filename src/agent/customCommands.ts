import fs from 'node:fs/promises';
import path from 'node:path';
import { configDir } from '../util/paths.js';
import { loadInstalledPackages } from '../config/packages.js';
import { Redactor } from '../safety/redaction.js';
import { readBoundedFile, splitFrontmatter } from './contextSources.js';
import type { ContextScope } from '../schema/context.js';

export const CUSTOM_COMMAND_LIMITS = {
  /** Maximum characters loaded from one command template. */
  fileChars: 16_000,
  /** Maximum number of custom commands discovered across both scopes. */
  commands: 64,
} as const;

/** Built-in slash commands. Custom commands may not replace these names. */
export const BUILTIN_COMMAND_NAMES = [
  'target',
  'run',
  'btw',
  'runbooks',
  'models',
  'themes',
  'effort',
  'policy',
  'status',
  'upgrade',
  'sidebar',
  'hosts',
  'mcp',
  'packages',
  'audit',
  'stop',
  'context',
  'reload',
  'sessions',
  'tree',
  'label',
  'fork',
  'new',
  'clear',
  'help',
  'quit',
  'exit',
] as const;

const RESERVED_NAMES = new Set<string>(BUILTIN_COMMAND_NAMES);

export interface CustomCommand {
  /** Command name without the leading slash. */
  name: string;
  description: string;
  argumentHint?: string;
  scope: ContextScope;
  /** Package that provided this command, when it came from an opsh package. */
  packageName?: string;
  path: string;
  /** Prompt template body without frontmatter, already redacted. */
  body: string;
  chars: number;
  bytes: number;
  truncated: boolean;
}

export interface LoadedCustomCommands {
  commands: CustomCommand[];
  warnings: string[];
}

export interface CustomCommandOptions {
  /** Launch workspace root; its `.opsh/commands` applies when set. */
  workspaceRoot?: string;
  /** Override the user config directory (tests). Defaults to `configDir()`. */
  userConfigDir?: string;
  /** Redacts secrets before a command template reaches a prompt. */
  redactor?: Redactor;
}

const COMMAND_NAME = /^[a-z0-9][a-z0-9_-]*$/;

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

async function listCommandFiles(
  root: string,
  warnings: string[],
): Promise<Array<{ name: string; file: string }>> {
  let stat;
  try {
    stat = await fs.lstat(root);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    warnings.push(`commands: could not inspect ${root}: ${(error as Error).message}`);
    return [];
  }
  if (stat.isSymbolicLink()) {
    warnings.push(`commands: ignored symlink ${root}`);
    return [];
  }
  if (!stat.isDirectory()) return [];
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    warnings.push(`commands: could not read ${root}: ${(error as Error).message}`);
    return [];
  }
  const files: Array<{ name: string; file: string }> = [];
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    const name = entry.name.slice(0, -3);
    if (!COMMAND_NAME.test(name)) {
      warnings.push(`commands: ignored "${entry.name}" in ${root}: use lowercase letters, numbers, dashes, or underscores`);
      continue;
    }
    if (RESERVED_NAMES.has(name)) {
      warnings.push(`commands: ignored "${entry.name}" in ${root}: /${name} is a built-in command`);
      continue;
    }
    files.push({ name, file: path.join(root, entry.name) });
  }
  return files;
}

async function loadCommand(
  name: string,
  file: string,
  scope: ContextScope,
  redactor: Redactor,
  warnings: string[],
  packageName?: string,
): Promise<CustomCommand | undefined> {
  const loaded = await readBoundedFile(
    file,
    CUSTOM_COMMAND_LIMITS.fileChars,
    `command ${name}`,
    redactor,
    warnings,
  );
  if (!loaded) return undefined;
  let parsed: { data: Record<string, unknown>; body: string };
  try {
    parsed = splitFrontmatter(loaded.content);
  } catch (error) {
    warnings.push(`commands: ignored "${file}": ${(error as Error).message}`);
    return undefined;
  }
  const body = parsed.body.trim();
  if (!body) {
    warnings.push(`commands: ignored "${file}": empty command body`);
    return undefined;
  }
  const description = typeof parsed.data.description === 'string' && parsed.data.description.trim()
    ? redactor.redact(parsed.data.description.trim())
    : 'Custom command';
  const rawHint =
    typeof parsed.data['argument-hint'] === 'string'
      ? parsed.data['argument-hint']
      : typeof parsed.data.argumentHint === 'string'
        ? parsed.data.argumentHint
        : '';
  const argumentHint = rawHint.trim() ? redactor.redact(rawHint.trim()) : undefined;
  return {
    name,
    description,
    ...(argumentHint ? { argumentHint } : {}),
    scope,
    ...(packageName ? { packageName } : {}),
    path: file,
    body,
    chars: body.length,
    bytes: loaded.bytes,
    truncated: loaded.truncated,
  };
}

/** Load layered user and project custom slash commands for the TUI. */
export async function loadCustomCommands(
  options: CustomCommandOptions = {},
): Promise<LoadedCustomCommands> {
  const warnings: string[] = [];
  const redactor = options.redactor ?? new Redactor();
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
        entry.resources.commands.map((dir) => ({
          scope: 'user' as const,
          dir,
          packageName: entry.name,
        })),
      ),
    { scope: 'user', dir: path.join(userDir, 'commands') },
  ];
  if (options.workspaceRoot) {
    roots.push(
      ...packages
        .filter((entry) => entry.scope === 'project')
        .flatMap((entry) =>
          entry.resources.commands.map((dir) => ({
            scope: 'project' as const,
            dir,
            packageName: entry.name,
          })),
        ),
      {
        scope: 'project',
        dir: path.join(options.workspaceRoot, '.opsh', 'commands'),
      },
    );
  }
  const byName = new Map<string, CustomCommand>();
  for (const root of roots) {
    const files = await listCommandFiles(root.dir, warnings);
    for (const entry of files) {
      const command = await loadCommand(
        entry.name,
        entry.file,
        root.scope,
        redactor,
        warnings,
        root.packageName,
      );
      if (!command) continue;
      // Later roots win: local config beats packages within a scope, and
      // project entries beat user entries.
      byName.set(command.name, command);
    }
  }
  const commands = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  if (commands.length > CUSTOM_COMMAND_LIMITS.commands) {
    warnings.push(
      `commands: only the first ${CUSTOM_COMMAND_LIMITS.commands} of ${commands.length} commands are available`,
    );
    return { commands: commands.slice(0, CUSTOM_COMMAND_LIMITS.commands), warnings };
  }
  return { commands, warnings };
}

/** Split command arguments into quoted words without invoking a shell. */
export function splitCommandArguments(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let started = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index]!;
    if (quote) {
      if (char === quote) {
        quote = undefined;
        continue;
      }
      if (char === '\\' && quote === '"' && index + 1 < input.length) {
        current += input[++index];
        started = true;
        continue;
      }
      current += char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        args.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === '\\' && index + 1 < input.length) {
      current += input[++index];
      started = true;
      continue;
    }
    current += char;
    started = true;
  }
  if (started) args.push(current);
  return args;
}

/**
 * Expand `$ARGUMENTS` and `$1`, `$2`, ... in a command body. When the body has
 * no placeholder and arguments were supplied, append them on a new paragraph.
 * Templates are plain prompts: no shell interpolation or command execution.
 */
export function expandCustomCommand(
  command: Pick<CustomCommand, 'body'>,
  rawArguments = '',
): string {
  const raw = rawArguments.trim();
  const args = splitCommandArguments(raw);
  let sawPlaceholder = false;
  const expanded = command.body.replace(/\$(ARGUMENTS|[1-9][0-9]*)/g, (_match, key: string) => {
    sawPlaceholder = true;
    if (key === 'ARGUMENTS') return raw;
    return args[Number(key) - 1] ?? '';
  });
  if (!sawPlaceholder && raw) return `${expanded}\n\n${raw}`.trim();
  return expanded.trim();
}
