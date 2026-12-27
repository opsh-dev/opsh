import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expandHome, sshConfigPath } from '../util/paths.js';
import { isHostKeyAlias } from './hostKeyAlias.js';
import type { AuthMethod, HostConfig } from './types.js';

interface Block {
  patterns: string[];
  /** Host patterns around the Include that brought this block in; all must match. */
  within: string[][];
  options: Map<string, string[]>;
  /** Not a `Host` line of its own: the start of an included file, or the rest of a block after an Include. */
  continued?: boolean;
}

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function tokenize(value: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        out.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out;
}

/** OpenSSH takes the rest of the line as it is, with quotes and `#`. */
function rawProxyCommand(line: string): string {
  return line.trim().replace(/^proxycommand[\s=]+/i, '');
}

/** OpenSSH refuses deeper nesting; it also bounds files that include each other. */
const MAX_INCLUDE_DEPTH = 16;
/** Total included files, so wildcards that include each other cannot multiply. */
const MAX_INCLUDED_FILES = 500;

interface ParseState {
  blocks: Block[];
  warnings: string[];
  /** Files being read, outermost first. */
  stack: string[];
  included: number;
}

/**
 * Parse the useful subset of OpenSSH config syntax, reading `Include` files in
 * place. Problems with an included file are reported in `warnings` and never
 * fail the parse. Match blocks are ignored.
 */
export async function parseSshConfig(
  text: string,
  options: { file?: string; warnings?: string[] } = {},
): Promise<Block[]> {
  const root: Block = { patterns: ['*'], within: [], options: new Map() };
  const state: ParseState = {
    blocks: [root],
    warnings: options.warnings ?? [],
    stack: options.file ? [path.resolve(options.file)] : [],
    included: 0,
  };
  await parseInto(text, root, state);
  return state.blocks;
}

/** Parse one file whose leading options belong to `start`. */
async function parseInto(text: string, start: Block, state: ParseState): Promise<void> {
  // Undefined inside a Match block, whose content is ignored.
  let current: Block | undefined = start;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)\s*(?:=|\s)\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const values = key === 'proxycommand' ? [rawProxyCommand(rawLine)] : tokenize(match[2] ?? '');
    if (key === 'host') {
      current = { patterns: values, within: start.within, options: new Map() };
      state.blocks.push(current);
      continue;
    }
    if (key === 'match') {
      // Importing conditional hosts is surprising.
      state.warnings.push('Match blocks are not supported; their settings were ignored');
      current = undefined;
      continue;
    }
    if (!current) continue;
    if (key === 'include') {
      for (const value of values) {
        for (const file of await includedFiles(value, state)) {
          await parseIncluded(file, current, state);
        }
      }
      // Later options of this block rank after the included ones.
      current = { ...current, options: new Map(), continued: true };
      state.blocks.push(current);
      continue;
    }
    const existing = current.options.get(key) ?? [];
    current.options.set(key, [...existing, ...values]);
  }
}

async function parseIncluded(file: string, parent: Block, state: ParseState): Promise<void> {
  if (state.stack.includes(file)) {
    state.warnings.push(`${file} includes itself; the repeated include was skipped`);
    return;
  }
  if (state.stack.length > MAX_INCLUDE_DEPTH) {
    state.warnings.push(`${file} was skipped: more than ${MAX_INCLUDE_DEPTH} nested includes`);
    return;
  }
  if (state.included >= MAX_INCLUDED_FILES) {
    if (state.included++ === MAX_INCLUDED_FILES) {
      state.warnings.push(`only the first ${MAX_INCLUDED_FILES} included files were read`);
    }
    return;
  }
  state.included++;
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // OpenSSH also ignores a missing file or a directory matched by a wildcard.
    if (code !== 'ENOENT' && code !== 'EISDIR') {
      state.warnings.push(`could not read ${file} (${code ?? (error as Error).message})`);
    }
    return;
  }
  // Everything in the file applies only where the including block does.
  const start: Block = {
    patterns: ['*'],
    within: [...parent.within, parent.patterns],
    options: new Map(),
    continued: true,
  };
  state.blocks.push(start);
  state.stack.push(file);
  await parseInto(text, start, state);
  state.stack.pop();
}

/** Resolve one Include argument to files in lexical order, as glob(3) does. */
async function includedFiles(value: string, state: ParseState): Promise<string[]> {
  if (/%|\$\{/.test(value)) {
    state.warnings.push(`Include ${value} was skipped: % tokens and environment variables are not supported`);
    return [];
  }
  // Relative paths start at ~/.ssh, not at the including file.
  const absolute = path.resolve(path.dirname(sshConfigPath()), expandHome(value));
  const { root } = path.parse(absolute);
  let found = [root];
  for (const segment of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    if (!/[*?[]/.test(segment)) {
      found = found.map((dir) => path.join(dir, segment));
      continue;
    }
    const pattern = wildcardPattern(segment);
    const next: string[] = [];
    for (const dir of found) {
      const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
          state.warnings.push(`could not read ${dir} (${error.code ?? error.message})`);
        }
        return [];
      });
      for (const name of names.sort()) {
        // Wildcards never match hidden files unless the pattern names the dot.
        if (name.startsWith('.') && !segment.startsWith('.')) continue;
        if (pattern.test(name)) next.push(path.join(dir, name));
      }
    }
    found = next;
  }
  return found;
}

/** One path segment of a file wildcard: `*`, `?`, and `[a-z]` or `[!a-z]`. */
function wildcardPattern(segment: string): RegExp {
  const source = segment.replace(/\[([!^]?)([^\]]+)\]|[\s\S]/g, (token, negate: string, set?: string) => {
    if (set !== undefined) return `[${negate ? '^' : ''}${set.replace(/[\\^[]/g, '\\$&')}]`;
    if (token === '*') return '.*';
    if (token === '?') return '.';
    return token.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  });
  try {
    return new RegExp(`^${source}$`);
  } catch {
    // An invalid range such as [z-a] matches nothing.
    return /(?!)/;
  }
}

function globMatches(pattern: string, value: string): boolean {
  const source = pattern
    .split('')
    .map((char) => {
      if (char === '*') return '.*';
      if (char === '?') return '.';
      return char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`, 'i').test(value);
}

/** Whether a Host block applies to `alias`, honoring `!` negations. */
function hostMatches(patterns: string[], alias: string): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (globMatches(pattern.slice(1), alias)) return false;
    } else if (globMatches(pattern, alias)) {
      matched = true;
    }
  }
  return matched;
}

/** Whether a block applies to `alias`, including the blocks that included it. */
function blockApplies(block: Block, alias: string): boolean {
  return [...block.within, block.patterns].every((patterns) => hostMatches(patterns, alias));
}

function option(blocks: Block[], key: string, alias: string): string | undefined {
  // OpenSSH applies the first value it finds while walking the file top to
  // bottom. The pseudo-block at index 0 holds options before the first Host.
  // Crucially, a non-matching Host block must never contribute values.
  for (const block of blocks) {
    if (!blockApplies(block, alias)) continue;
    const values = block.options.get(key);
    if (values?.length) return values[0];
  }
  return undefined;
}

/** OpenSSH uses whichever of ProxyJump and ProxyCommand it reads first, even when that one is `none`. */
function firstProxy(blocks: Block[], alias: string): { key: string; value: string } | undefined {
  for (const block of blocks) {
    if (!blockApplies(block, alias)) continue;
    // Options keep the order in which the block sets them.
    for (const [key, values] of block.options) {
      if ((key !== 'proxyjump' && key !== 'proxycommand') || !values[0]) continue;
      return values[0].toLowerCase() === 'none' ? undefined : { key, value: values[0] };
    }
  }
  return undefined;
}

/** Every value of an option that accumulates, such as IdentityFile, in reading order. */
function allOptions(blocks: Block[], key: string, alias: string): string[] {
  return blocks.filter((block) => blockApplies(block, alias)).flatMap((block) => block.options.get(key) ?? []);
}

/** Expand `%` tokens in one pass. Undefined when the value uses one opsh does not know. */
export function expandTokens(value: string, tokens: Readonly<Record<string, string>>): string | undefined {
  let known = true;
  const expanded = value.replace(/%(.?)/g, (_match, token: string) => {
    if (token === '%') return '%';
    const replacement = tokens[token];
    if (replacement === undefined) known = false;
    return replacement ?? '';
  });
  return known ? expanded : undefined;
}

async function fileExists(file: string): Promise<boolean> {
  return fs.access(file).then(
    () => true,
    () => false,
  );
}

export interface ImportResult {
  hosts: HostConfig[];
  skipped: string[];
  /** Settings and included files that could not be used. */
  warnings: string[];
}

export async function importSshConfig(file = sshConfigPath()): Promise<ImportResult> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hosts: [], skipped: [], warnings: [] };
    }
    throw error;
  }
  const warnings: string[] = [];
  const blocks = await parseSshConfig(text, { file, warnings });
  const hosts: HostConfig[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const severalKeys: string[] = [];
  for (const [index, block] of blocks.entries()) {
    if (index === 0 || block.continued) continue;
    if (block.patterns.length === 0) continue;
    if (block.patterns.some((pattern) => /[*?!]/.test(pattern))) {
      skipped.push(block.patterns.join(' '));
      continue;
    }
    for (const alias of block.patterns) {
      if (!alias || seen.has(alias)) continue;
      // A Host inside a file included by another Host block may never apply.
      if (!blockApplies(block, alias)) continue;
      seen.add(alias);
      const hostname = option(blocks, 'hostname', alias);
      const address = (hostname && expandTokens(hostname, { h: alias })) ?? hostname ?? alias;
      const user = option(blocks, 'user', alias) ?? os.userInfo().username;
      const configuredPort = Number(option(blocks, 'port', alias) ?? '22');
      const port = Number.isFinite(configuredPort) && configuredPort > 0 ? configuredPort : 22;
      const tokens = {
        d: os.homedir(),
        h: address,
        n: alias,
        p: String(port),
        r: user,
        u: os.userInfo().username,
      };
      const identities: string[] = [];
      for (const value of allOptions(blocks, 'identityfile', alias)) {
        if (value.toLowerCase() === 'none') continue;
        const expanded = value.includes('${') ? undefined : expandTokens(value, tokens);
        if (expanded === undefined) {
          warnings.push(`IdentityFile ${value} was skipped: it uses a token or variable opsh does not support`);
          continue;
        }
        identities.push(expandHome(expanded));
      }
      // A host has one key in opsh. OpenSSH skips missing files, so take the first that exists.
      const existing: string[] = [];
      for (const identity of new Set(identities)) if (await fileExists(identity)) existing.push(identity);
      if (existing.length > 1) severalKeys.push(alias);
      const identity = existing[0] ?? identities[0];
      const proxy = firstProxy(blocks, alias);
      const keyAlias = option(blocks, 'hostkeyalias', alias);
      const usableAlias = keyAlias !== undefined && isHostKeyAlias(keyAlias);
      if (keyAlias && !usableAlias) warnings.push(`HostKeyAlias ${keyAlias} of ${alias} was skipped: it is not a plain name`);
      const auth: AuthMethod = identity
        ? { type: 'key', keyPath: identity }
        : { type: 'agent' };
      hosts.push({
        name: alias,
        address,
        port,
        user,
        auth,
        ...(proxy?.key === 'proxyjump' ? { proxyJump: proxy.value } : {}),
        ...(proxy?.key === 'proxycommand' ? { proxyCommand: proxy.value } : {}),
        ...(usableAlias ? { hostKeyAlias: keyAlias } : {}),
        tags: [],
      });
    }
  }
  if (severalKeys.length > 0) {
    warnings.push(`only the first existing IdentityFile is used for: ${severalKeys.join(', ')}`);
  }
  return { hosts, skipped, warnings: [...new Set(warnings)] };
}
