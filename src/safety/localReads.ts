import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { TargetPlatform } from '../config/types.js';
import { isSensitiveReadPath } from './paths.js';
import { parseShell, ShellSyntaxError, UNKNOWN, type Word } from './shell.js';

/**
 * Containment check for local commands. The read-only proof says a command
 * changes nothing; it does not say what the command shows the model. Locally
 * that matters more than on a server: the shell inherits the operator's
 * environment, and the home directory holds keys, tokens, and histories that no
 * pattern list covers. A proven local read therefore runs without asking only
 * when every command is listed here, every path stays inside the workspace, and
 * nothing it can reach looks like a secret. Anything else asks.
 */

/** Commands whose output comes only from their arguments, stdin, and basic system state. */
const COMMANDS = new Set(
  (
    'ls dir cat tac nl head tail wc cut tr column sort uniq grep egrep fgrep find xargs sed awk gawk mawk ' +
    'diff cmp comm stat basename dirname realpath readlink tree git echo printf pwd cd true false test [ [[ ' +
    'date whoami id uname hostname nproc uptime free df du which sha256sum sha1sum sha512sum md5sum cksum sum'
  ).split(' '),
);
/** Programs `xargs` may run on the names that `find` produced: these print file contents. */
const XARGS_CONTENT = new Set('cat head tail grep egrep fgrep sort'.split(' '));
/** These print only names, counts, sizes, or hashes. */
const XARGS_SUMMARY = new Set('ls wc stat basename dirname du sha256sum sha1sum sha512sum md5sum cksum'.split(' '));
/** Options that take the files to read from a list instead of the command line. */
const FILE_LIST_OPTION = /^--?files|^--from-file/;
/** awk variables that open other files or expose the environment. */
const AWK_ESCAPE = /ARG[VC]|ENVIRON|PROCINFO/;
/** Skipped while scanning, as the typed search tools do. */
const UNSCANNED = new Set(['.git', 'node_modules']);
/**
 * Source files named after what they handle, such as a lexer in `tokens.ts`.
 * Languages often used for configuration, such as Python and PHP, are exempt
 * only for `tokens`.
 */
const NAMED_SOURCE =
  /^(?:(?:tokens?|credentials|secrets?)\.(?:[cm]?tsx?|go|rs|java|kt|cs|c|h|cpp|hpp|swift)|tokens?\.(?:[cm]?jsx?|py|rb|php|css|scss|md))$/i;
const MAX_SCAN_ENTRIES = 20_000;

interface Reach {
  /** Paths named on the command line. */
  paths: string[];
  /** Directories whose files are read without being named. */
  trees: string[];
  /** File names are split on blanks before they are used as paths. */
  splitsNames: boolean;
}

const isWithin = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** The files a recursive grep searches; `.` when they cannot be told apart from option values. */
function grepTargets(args: string[]): string[] {
  const operands: string[] = [];
  let patternGiven = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith('-') || arg === '-') {
      operands.push(arg);
    } else if (arg.startsWith('--')) {
      if (/^--(?:regexp|file)=/.test(arg)) patternGiven = true;
      else if (!arg.includes('=') && !/^--(?:recursive|dereference-recursive|line-number|ignore-case|word-regexp|files-with-matches|count|no-messages|extended-regexp|fixed-strings|only-matching|invert-match)$/.test(arg)) {
        return ['.'];
      }
    } else if (/[ABCmdDef]$/.test(arg)) {
      if (/[ef]$/.test(arg)) patternGiven = true;
      index++;
    } else if (/[ef]/.test(arg)) {
      return ['.'];
    }
  }
  const files = patternGiven ? operands : operands.slice(1);
  return files.length > 0 ? files : ['.'];
}

/** The path an argument may name: itself, or the value attached to an option. */
function pathText(text: string): string | undefined {
  if (!text.startsWith('-') || text === '-') return text;
  if (text.startsWith('--')) return text.includes('=') ? text.slice(text.indexOf('=') + 1) : undefined;
  return text.length > 2 ? text.slice(2) : undefined;
}

/** What a command line reads, or the reason it must ask. */
function reachOf(source: string): Reach | string {
  let parsed;
  try {
    parsed = parseShell(source);
  } catch (error) {
    if (error instanceof ShellSyntaxError) return `Shell syntax that opsh cannot analyze: ${error.message}`;
    throw error;
  }
  const reach: Reach = { paths: [], trees: [], splitsNames: false };
  const visit = (word: Word): string | undefined => {
    if (word.text.includes(UNKNOWN)) return 'Uses a variable or substitution whose value is not visible';
    if (!word.literal) {
      const pattern = word.text.search(/[*?[]/);
      if (pattern < 0 || /[{~]/.test(word.text)) return `Uses an expansion that opsh cannot check: ${word.text}`;
      const prefix = word.text.slice(0, pattern);
      if (word.text.startsWith('-')) {
        // `--include=*.ts` only expands to files with that odd name.
        const value = pathText(prefix);
        if (value) reach.paths.push(value);
        return undefined;
      }
      reach.trees.push(path.posix.dirname(`${prefix}x`));
      if (word.text.slice(pattern).split('/').includes('..')) return `Reads outside the workspace: ${word.text}`;
      return undefined;
    }
    if (/^-[^-].*\//.test(word.text)) return `Reads a path attached to an option: ${word.text}`;
    const text = pathText(word.text);
    if (text) reach.paths.push(text);
    return undefined;
  };

  for (const input of parsed.reads) {
    const problem = visit(input);
    if (problem) return problem;
  }
  for (const [index, { words }] of parsed.commands.entries()) {
    const name = words[0]?.text;
    if (name === undefined) continue;
    const args = words.slice(1);
    const texts = args.map((arg) => arg.text);
    if (!COMMANDS.has(name)) return `${name} can show more than workspace files`;
    if (texts.some((text) => FILE_LIST_OPTION.test(text))) return 'Reads a list of files that is not visible';
    for (const arg of args) {
      const problem = visit(arg);
      if (problem) return problem;
    }
    if (/awk$/.test(name) && texts.some((text) => AWK_ESCAPE.test(text))) {
      return 'The awk program can read other files or the environment';
    }
    if (name === 'cd') reach.paths.push(`\0cd:${texts[0] ?? '~'}`);
    if (name === 'find' && texts.some((text) => /^-(?:exec|execdir)$/.test(text))) return 'find runs another command';
    if (/grep$/.test(name) && texts.some((text) => /^-[a-zA-Z]*[rR]|^--(?:recursive|dereference-recursive)$/.test(text))) {
      reach.trees.push(...grepTargets(texts));
    }
    // diff compares the files of two directories even without -r.
    if (name === 'diff') reach.trees.push(...texts.filter((text) => !text.startsWith('-')));
    if (name === 'git' && texts.some((text) => /^--no-i/.test(text))) return 'git compares files outside the repository';
    if (name === 'xargs') {
      let start = 0;
      while (texts[start]?.startsWith('-')) start += /^-[nPLI]$/.test(texts[start]!) ? 2 : 1;
      const program = texts[start];
      const summary = program === undefined || XARGS_SUMMARY.has(program);
      if (!summary && !XARGS_CONTENT.has(program)) return `xargs runs ${program}`;
      // The names must come from `find`: any other producer could print a path outside the workspace.
      const roots: string[] = [];
      for (const producer of parsed.commands.slice(0, index)) {
        const [first, ...rest] = producer.words.map((word) => word.text);
        if (first === undefined || first === 'cd' || first === 'xargs') continue;
        if (first === 'find') {
          if (rest.some((text) => /^-(?:printf|L|H|follow)$/.test(text))) return 'xargs reads names that are not plain workspace paths';
          const expression = rest.findIndex((text) => /^[-(!]/.test(text));
          const named = expression < 0 ? rest : rest.slice(0, expression);
          roots.push(...(named.length > 0 ? named : ['.']));
        } else if (first === 'wc' ? rest.every((text) => text.startsWith('-')) : first === 'echo' && rest.every((text) => /^[\w=-]*$/.test(text))) {
          continue; // Separators and counts between pipelines cannot name a path that was not checked.
        } else if (!/^(?:sort|uniq|head|tail)$/.test(first) || rest.some((text) => !/^(?:-.*|\+?\d+)$/.test(text))) {
          return `xargs reads names that ${first} produced`;
        }
      }
      if (roots.length === 0) return 'xargs reads names that are not visible';
      if (!summary) {
        reach.trees.push(...roots);
        reach.splitsNames = true;
      }
    }
  }
  return reach;
}

/** Why a proven read-only local command must still ask, or undefined when it may run. */
export async function localReadConcern(
  source: string,
  root: string,
  platform: TargetPlatform,
): Promise<string | undefined> {
  // Windows runs local commands through cmd.exe, which the `sh` parser does not describe.
  if (platform === 'windows') return 'Local commands on Windows are not analyzed';
  const reach = reachOf(source);
  if (typeof reach === 'string') return reach;
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch {
    return 'The workspace cannot be resolved';
  }

  /** The canonical path; a missing file keeps its lexical path and cannot be read anyway. */
  const resolve = async (text: string): Promise<string | undefined> => {
    const target = path.resolve(root, text);
    if (text === '/dev/null') return target;
    if (!isWithin(root, target) && !isWithin(realRoot, target)) return undefined;
    try {
      const real = await fs.realpath(target);
      return isWithin(realRoot, real) ? real : undefined;
    } catch (error) {
      return ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE'].includes((error as NodeJS.ErrnoException).code ?? '')
        ? target
        : undefined;
    }
  };
  const exists = (target: string): Promise<boolean> =>
    fs.access(target).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR',
    );
  const isSecret = (target: string): boolean => isSensitiveReadPath(target, platform);

  for (const text of reach.paths) {
    if (text.startsWith('\0cd:')) {
      // Later relative paths are resolved from the root, so the directory may not change.
      if ((await resolve(text.slice(4))) !== realRoot) return 'Changes the directory that later paths are resolved from';
      continue;
    }
    // `git show HEAD:path` names a file after the colon.
    for (const part of new Set([text, text.slice(text.indexOf(':') + 1)])) {
      const real = await resolve(part);
      if (real === undefined) return `Reads outside the workspace: ${part}`;
      // A word that names no file, such as a search pattern, reads nothing; a git revision path still might.
      const named = part !== text || (await exists(real));
      if (named && (isSecret(path.resolve(root, part)) || isSecret(real))) return `Reads a sensitive file: ${part}`;
    }
  }

  let remaining = MAX_SCAN_ENTRIES;
  const scan = async (directory: string): Promise<string | undefined> => {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      // A file or a missing operand, such as the grep pattern, has nothing to scan.
      return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
        ? undefined
        : 'A directory cannot be checked for sensitive files';
    }
    for (const entry of entries) {
      if (--remaining < 0) return 'Too many files to check for sensitive ones';
      const full = path.join(directory, entry.name);
      const shown = path.relative(realRoot, full);
      if (reach.splitsNames && /[\s'"\\]/.test(entry.name)) return `xargs would split this file name: ${shown}`;
      if (isSecret(full) && !NAMED_SOURCE.test(entry.name)) return `Can read a sensitive file: ${shown}`;
      if (entry.isSymbolicLink()) {
        const real = await resolve(full);
        if (real === undefined || isSecret(real)) return `Can follow a link to a file outside the workspace: ${shown}`;
      } else if (entry.isDirectory() && !UNSCANNED.has(entry.name)) {
        const found = await scan(full);
        if (found) return found;
      }
    }
    return undefined;
  };
  for (const tree of new Set(reach.trees)) {
    const real = await resolve(tree);
    if (real === undefined) return `Reads outside the workspace: ${tree}`;
    const found = await scan(real);
    if (found) return found;
  }
  return undefined;
}
