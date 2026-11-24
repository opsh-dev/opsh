import type { HostConfig } from '../config/types.js';
import { UserError } from '../util/errors.js';

type Token =
  | { type: 'AND' | 'OR' | 'NOT' | 'LPAREN' | 'RPAREN' }
  | { type: 'TERM'; value: string };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'OR' });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN' });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let value = '';
      while (i < input.length && input[i] !== quote) value += input[i++];
      if (input[i] !== quote) throw new UserError(`opsh: unterminated quoted target in "${input}"`);
      i++;
      tokens.push({ type: 'TERM', value });
      continue;
    }
    let value = '';
    while (i < input.length && !/[\s,()]/.test(input[i]!)) value += input[i++];
    if (!value) throw new UserError(`opsh: unexpected character "${ch}" in target expression`);
    const upper = value.toUpperCase();
    if (upper === 'AND' || upper === 'OR' || upper === 'NOT') tokens.push({ type: upper });
    else tokens.push({ type: 'TERM', value });
  }
  return tokens;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function matchValue(value: string | undefined, pattern: string): boolean {
  if (value === undefined) return false;
  return globToRegExp(pattern).test(value);
}

export interface TargetResolution {
  expression: string;
  hosts: HostConfig[];
  missingTerms: string[];
}

type Ast =
  | { type: 'term'; value: string }
  | { type: 'and'; left: Ast; right: Ast }
  | { type: 'or'; left: Ast; right: Ast }
  | { type: 'not'; value: Ast };

class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[], private readonly input: string) {}

  parse(): Ast {
    const ast = this.parseOr();
    if (this.index < this.tokens.length) {
      throw new UserError(`opsh: unexpected token in target expression "${this.input}"`);
    }
    return ast;
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private parseOr(): Ast {
    let left = this.parseAnd();
    while (this.peek()?.type === 'OR') {
      this.index++;
      left = { type: 'or', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Ast {
    let left = this.parseUnary();
    while (true) {
      const token = this.peek();
      if (!token) break;
      if (token.type === 'AND') {
        this.index++;
        left = { type: 'and', left, right: this.parseUnary() };
        continue;
      }
      if (token.type === 'TERM' || token.type === 'NOT' || token.type === 'LPAREN') {
        left = { type: 'and', left, right: this.parseUnary() };
        continue;
      }
      break;
    }
    return left;
  }

  private parseUnary(): Ast {
    const token = this.peek();
    if (!token) throw new UserError(`opsh: incomplete target expression "${this.input}"`);
    if (token.type === 'NOT') {
      this.index++;
      return { type: 'not', value: this.parseUnary() };
    }
    if (token.type === 'LPAREN') {
      this.index++;
      const value = this.parseOr();
      if (this.peek()?.type !== 'RPAREN') {
        throw new UserError(`opsh: missing ")" in target expression "${this.input}"`);
      }
      this.index++;
      return value;
    }
    if (token.type === 'TERM') {
      this.index++;
      return { type: 'term', value: token.value };
    }
    throw new UserError(`opsh: unexpected "${token.type}" in target expression "${this.input}"`);
  }
}

function evaluate(ast: Ast, hosts: HostConfig[], missing: Set<string>): Set<string> {
  switch (ast.type) {
    case 'term': {
      const term = ast.value.trim();
      const lower = term.toLowerCase();
      if (!term) return new Set();
      if (lower === 'all') return new Set(hosts.map((host) => host.name));
      if (lower.startsWith('tag:')) {
        const pattern = term.slice(4);
        const matches = hosts.filter((host) => host.tags.some((tag) => matchValue(tag, pattern)));
        if (matches.length === 0) missing.add(term);
        return new Set(matches.map((host) => host.name));
      }
      if (lower.startsWith('group:')) {
        const pattern = term.slice(6);
        const matches = hosts.filter((host) => matchValue(host.group, pattern));
        if (matches.length === 0) missing.add(term);
        return new Set(matches.map((host) => host.name));
      }
      if (lower.startsWith('name:') || lower.startsWith('host:')) {
        const pattern = term.slice(term.indexOf(':') + 1);
        const matches = hosts.filter((host) => matchValue(host.name, pattern));
        if (matches.length === 0) missing.add(term);
        return new Set(matches.map((host) => host.name));
      }
      const exact = hosts.filter((host) => host.name.toLowerCase() === lower);
      if (exact.length === 0) missing.add(term);
      return new Set(exact.map((host) => host.name));
    }
    case 'not': {
      const excluded = evaluate(ast.value, hosts, missing);
      return new Set(hosts.filter((host) => !excluded.has(host.name)).map((host) => host.name));
    }
    case 'and': {
      const left = evaluate(ast.left, hosts, missing);
      const right = evaluate(ast.right, hosts, missing);
      return new Set([...left].filter((name) => right.has(name)));
    }
    case 'or': {
      const left = evaluate(ast.left, hosts, missing);
      const right = evaluate(ast.right, hosts, missing);
      return new Set([...left, ...right]);
    }
  }
}

/**
 * Resolve a target expression against all known hosts.
 * Supported: names, comma lists, tag:/group:/name:, parentheses, AND/OR/NOT, all, and globs (* ?).
 */
export function resolveTarget(expression: string, hosts: HostConfig[]): TargetResolution {
  const trimmed = expression.trim();
  if (!trimmed) throw new UserError('opsh: target expression is empty');
  const tokens = tokenize(trimmed);
  if (tokens.length === 0) throw new UserError('opsh: target expression is empty');
  const ast = new Parser(tokens, trimmed).parse();
  const missing = new Set<string>();
  const names = evaluate(ast, hosts, missing);
  return {
    expression: trimmed,
    hosts: hosts.filter((host) => names.has(host.name)),
    missingTerms: [...missing],
  };
}

export function targetCountLabel(expression: string, selectedCount: number, totalCount: number): string {
  if (expression === 'all' || (totalCount > 0 && selectedCount === totalCount)) {
    return `[target: all ${selectedCount}/${totalCount} hosts]`;
  }
  const shown = expression.length <= 28 ? ` · ${expression}` : '';
  return `[target: ${selectedCount}/${totalCount} hosts${shown}]`;
}
