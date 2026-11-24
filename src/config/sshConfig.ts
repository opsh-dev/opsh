import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expandHome, sshConfigPath } from '../util/paths.js';
import type { AuthMethod, HostConfig } from './types.js';

interface Block {
  patterns: string[];
  options: Map<string, string[]>;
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

/** Parse the useful subset of OpenSSH config syntax. Included files and Match blocks are handled conservatively. */
export function parseSshConfig(text: string): Block[] {
  const blocks: Block[] = [{ patterns: ['*'], options: new Map() }];
  let current = blocks[0]!;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)\s*(?:=|\s)\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const values = tokenize(match[2] ?? '');
    if (key === 'host') {
      current = { patterns: values, options: new Map() };
      blocks.push(current);
      continue;
    }
    if (key === 'match') {
      // Match blocks are intentionally ignored: importing conditional hosts is surprising.
      current = { patterns: [], options: new Map() };
      continue;
    }
    const existing = current.options.get(key) ?? [];
    current.options.set(key, [...existing, ...values]);
  }
  return blocks;
}

function option(blocks: Block[], index: number, key: string): string | undefined {
  // OpenSSH uses the first value obtained across global and host-specific blocks.
  for (let i = 0; i <= index; i++) {
    const values = blocks[i]?.options.get(key);
    if (values?.length) return values[0];
  }
  return undefined;
}

function identityPath(value: string): string {
  if (value === '~' || value.startsWith('~/')) return expandHome(value);
  if (value.startsWith('%d')) return path.join(os.homedir(), value.slice(2));
  return expandHome(value);
}

export interface ImportResult {
  hosts: HostConfig[];
  skipped: string[];
}

export async function importSshConfig(file = sshConfigPath()): Promise<ImportResult> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hosts: [], skipped: [] };
    }
    throw error;
  }
  const blocks = parseSshConfig(text);
  const hosts: HostConfig[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const [index, block] of blocks.entries()) {
    if (index === 0) continue;
    if (block.patterns.length === 0) continue;
    if (block.patterns.some((pattern) => /[*?!]/.test(pattern))) {
      skipped.push(block.patterns.join(' '));
      continue;
    }
    for (const alias of block.patterns) {
      if (!alias || seen.has(alias)) continue;
      seen.add(alias);
      const address = option(blocks, index, 'hostname') ?? alias;
      const user = option(blocks, index, 'user') ?? os.userInfo().username;
      const port = Number(option(blocks, index, 'port') ?? '22');
      const identity = option(blocks, index, 'identityfile');
      const proxy = option(blocks, index, 'proxyjump');
      const auth: AuthMethod = identity
        ? { type: 'key', keyPath: identityPath(identity) }
        : { type: 'agent' };
      hosts.push({
        name: alias,
        address,
        port: Number.isFinite(port) && port > 0 ? port : 22,
        user,
        auth,
        ...(proxy && proxy !== 'none' ? { proxyJump: proxy.replace(/^[^@]+@/, '').split(':')[0] } : {}),
        tags: [],
      });
    }
  }
  return { hosts, skipped };
}
