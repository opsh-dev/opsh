/**
 * A small parser for the POSIX `sh` that runs remote commands. It lists every
 * simple command a command line could run, including those inside
 * substitutions, subshells, loops, and conditionals. It is not a full grammar:
 * anything it does not understand throws `ShellSyntaxError`, and the caller
 * must treat the command line as unknown.
 */

export class ShellSyntaxError extends Error {}

/** Stands for an expansion whose value is unknown in `Word.text`. */
export const UNKNOWN = '\0';

export interface Word {
  /** Unquoted text. Each expansion is replaced with `UNKNOWN`. */
  text: string;
  /** No expansion of any kind; `text` is exactly what the command receives. */
  literal: boolean;
  /** Contains no data from variables or substitutions, apart from literal loop values. */
  known: boolean;
  /** Could expand to an option, or to several words. */
  mayBeOption: boolean;
  /** Literal and written without quotes or escapes, as keywords must be. */
  plain: boolean;
  /** Set when the word has the form NAME=value with an unquoted name. */
  assignment?: { name: string; value: string };
}

export interface SimpleCommand {
  assignments: { name: string; value: string }[];
  words: Word[];
}

export interface ParsedShell {
  commands: SimpleCommand[];
  /** Redirection targets that create or modify a file. */
  writes: string[];
  /** Input redirection targets and here-strings. */
  reads: Word[];
}

const MAX_DEPTH = 16;
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', '{', '}', '!', 'time']);
const HARMLESS_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);
/** Plain expansions with no nested commands, assignment, or arithmetic. */
const PARAMETER = /^\{([A-Za-z_]\w*)((?::?[-+]|##?|%%?)[^$`{}"'\\@!()<>;|&]*)?\}/;
/** Loop values that cannot be an option, split into words, or be expanded again. */
const LOOP_VALUE = /^[\w./][\w@.:/%+,-]*$/;

/**
 * Variable names whose value cannot change how other commands run. Uppercase
 * names such as PATH, IFS, or LD_PRELOAD can.
 */
export function isInertVariable(name: string): boolean {
  return /^([a-z_][a-z0-9_]*|[A-Z])$/.test(name) && !name.endsWith('_proxy');
}

/** Single-quoted text that a shell builtin could evaluate later, such as an array subscript. */
export function hidesSubstitution(text: string): boolean {
  return text.includes('$(') || text.includes('`') || text.includes('${');
}

export function parseShell(source: string): ParsedShell {
  return new Parser(source).parse();
}

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly commands: SimpleCommand[] = [];
  private readonly writes: string[] = [];
  private readonly reads: Word[] = [];
  /** Loop variables that only take literal values. */
  private readonly loopVariables = new Set<string>();
  private readonly assigned = new Set<string>();

  constructor(private readonly source: string) {}

  parse(): ParsedShell {
    if (this.source.includes(UNKNOWN)) throw new ShellSyntaxError('NUL byte');
    this.parseList(false);
    for (const name of this.loopVariables) {
      if (this.assigned.has(name)) throw new ShellSyntaxError(`loop variable ${name} is reassigned`);
    }
    return { commands: this.commands, writes: this.writes, reads: this.reads };
  }

  private parseList(nested: boolean): void {
    if (++this.depth > MAX_DEPTH) throw new ShellSyntaxError('nesting is too deep');
    let words: Word[] = [];
    let afterGroup = false;
    let redirected = false;
    const flush = (): void => {
      if (words.length > 0) {
        if (afterGroup) throw new ShellSyntaxError('words after a group');
        this.addCommand(words);
      }
      words = [];
      afterGroup = false;
      redirected = false;
    };
    for (;;) {
      this.skipBlanks();
      const ch = this.source[this.pos];
      if (ch === undefined) {
        if (nested) throw new ShellSyntaxError('missing )');
        flush();
        break;
      }
      if (ch === '\n' || ch === ';' || ch === '|' || (ch === '&' && this.source[this.pos + 1] !== '>')) {
        this.pos++;
        flush();
        continue;
      }
      if (ch === ')') {
        if (!nested) throw new ShellSyntaxError('unexpected )');
        this.pos++;
        flush();
        break;
      }
      if (ch === '(') {
        const position = !afterGroup && !redirected && words.every((word) => word.plain && KEYWORDS.has(word.text));
        if (!position || this.source[this.pos + 1] === '(') throw new ShellSyntaxError('unsupported (');
        this.pos++;
        words = [];
        this.parseList(true);
        afterGroup = true;
        continue;
      }
      if (this.isRedirection()) {
        // dash reads `a &>f b` as `a & >f b`, so what follows is a new command.
        if (ch === '&') flush();
        this.parseRedirection();
        redirected = true;
        continue;
      }
      const word = this.parseWord();
      const next = this.source[this.pos];
      const descriptor = word.plain && /^\d+$/.test(word.text) && (next === '<' || next === '>');
      if (!descriptor) words.push(word);
    }
    this.depth--;
  }

  /** Skip blanks, line continuations, and comments. */
  private skipBlanks(): void {
    for (;;) {
      const ch = this.source[this.pos];
      if (ch === ' ' || ch === '\t') this.pos++;
      else if (ch === '\\' && this.source[this.pos + 1] === '\n') this.pos += 2;
      else if (ch === '#') while (this.pos < this.source.length && this.source[this.pos] !== '\n') this.pos++;
      else return;
    }
  }

  private isRedirection(): boolean {
    const ch = this.source[this.pos];
    if (ch === '<') return this.source[this.pos + 1] !== '(';
    return ch === '>' || ch === '&';
  }

  private parseRedirection(): void {
    const operator = /^(&>>?|<<<|<<|<>|<&|<|>>|>&|>\||>)/.exec(this.source.slice(this.pos, this.pos + 3))?.[0];
    if (!operator || operator === '<<') throw new ShellSyntaxError('unsupported redirection');
    this.pos += operator.length;
    this.skipBlanks();
    const next = this.source[this.pos];
    if (next === undefined || '\n;|&()<>'.includes(next)) throw new ShellSyntaxError('missing redirection target');
    const target = this.parseWord();
    if (operator === '<<<') {
      this.reads.push(target);
      return;
    }
    if ((operator === '>&' || operator === '<&') && target.literal && /^(\d+-?|-)$/.test(target.text)) return;
    if (operator === '<') {
      if (/^\/dev\/(tcp|udp)\b/.test(target.text)) throw new ShellSyntaxError('network redirection');
      this.reads.push(target);
      return;
    }
    if (operator === '<&') throw new ShellSyntaxError('unsupported redirection');
    if (!target.literal || !HARMLESS_TARGETS.has(target.text)) this.writes.push(target.text);
  }

  private parseWord(): Word {
    const word: Word = { text: '', literal: true, known: true, mayBeOption: false, plain: true };
    let bracketAt = -1;
    const pattern = (atStart: boolean): void => {
      word.literal = false;
      if (atStart) word.mayBeOption = true;
    };
    for (;;) {
      const ch = this.source[this.pos];
      if (ch === undefined || ' \t\n;&|>)'.includes(ch)) break;
      if (ch === '<') {
        if (this.source[this.pos + 1] !== '(') break;
        // Process substitution: the command receives a /dev/fd path.
        this.pos += 2;
        this.parseList(true);
        word.text += UNKNOWN;
        word.literal = false;
        word.known = false;
        continue;
      }
      if (ch === '(') throw new ShellSyntaxError('unsupported (');
      if (ch === '`') throw new ShellSyntaxError('backtick substitution');
      if (ch === "'") {
        const end = this.source.indexOf("'", this.pos + 1);
        if (end < 0) throw new ShellSyntaxError('unterminated quote');
        word.text += this.source.slice(this.pos + 1, end);
        word.plain = false;
        this.pos = end + 1;
        continue;
      }
      if (ch === '"') {
        word.plain = false;
        this.parseDoubleQuotes(word);
        continue;
      }
      if (ch === '\\') {
        const next = this.source[this.pos + 1];
        if (next === undefined) throw new ShellSyntaxError('trailing backslash');
        if (next !== '\n') {
          word.text += next;
          word.plain = false;
        }
        this.pos += 2;
        continue;
      }
      if (ch === '$') {
        this.parseDollar(word, false);
        continue;
      }
      if (ch === '*' || ch === '?') pattern(word.text === '');
      if (ch === '[' && bracketAt < 0) bracketAt = word.text.length;
      if (ch === ']' && bracketAt >= 0) pattern(bracketAt === 0);
      if (ch === '~' && word.text === '') word.literal = false;
      if (ch === '{' && this.source[this.pos + 1] === '}') {
        word.text += '{}';
        this.pos += 2;
        continue;
      }
      if (ch === '{' && !(word.text === '' && /[\s;]/.test(this.source[this.pos + 1] ?? ' '))) pattern(true);
      if (ch === '=' && word.plain && word.literal && !word.assignment && /^[A-Za-z_]\w*\+?$/.test(word.text)) {
        word.assignment = { name: word.text.replace('+', ''), value: '' };
      }
      word.text += ch;
      this.pos++;
    }
    if (!word.literal) word.plain = false;
    if (word.assignment) word.assignment.value = word.text.slice(word.text.indexOf('=') + 1);
    return word;
  }

  private parseDoubleQuotes(word: Word): void {
    this.pos++;
    for (;;) {
      const ch = this.source[this.pos];
      if (ch === undefined) throw new ShellSyntaxError('unterminated quote');
      if (ch === '`') throw new ShellSyntaxError('backtick substitution');
      if (ch === '"') {
        this.pos++;
        return;
      }
      if (ch === '$') {
        this.parseDollar(word, true);
        continue;
      }
      if (ch === '\\') {
        const next = this.source[this.pos + 1];
        if (next === undefined) throw new ShellSyntaxError('unterminated quote');
        if (next !== '\n') word.text += '$`"\\'.includes(next) ? next : ch + next;
        this.pos += 2;
        continue;
      }
      word.text += ch;
      this.pos++;
    }
  }

  private parseDollar(word: Word, quoted: boolean): void {
    const rest = this.source.slice(this.pos + 1, this.pos + 1 + 256);
    const next = rest[0] ?? '';
    if (next === '(') {
      if (rest[1] === '(') throw new ShellSyntaxError('arithmetic expansion');
      this.pos += 2;
      this.parseList(true);
      this.expand(word, quoted);
      return;
    }
    if (next === '{') {
      const match = PARAMETER.exec(rest);
      if (!match) throw new ShellSyntaxError('unsupported parameter expansion');
      this.pos += 1 + match[0].length;
      this.expand(word, quoted, match[2] === undefined ? match[1] : undefined);
      return;
    }
    const name = /^(?:[A-Za-z_]\w*|[0-9?#$!@*-])/.exec(rest)?.[0];
    if (name) {
      this.pos += 1 + name.length;
      this.expand(word, quoted && name !== '@', name);
      return;
    }
    if (next === '[' || (!quoted && (next === "'" || next === '"'))) throw new ShellSyntaxError('unsupported quoting');
    word.text += '$';
    this.pos++;
  }

  private expand(word: Word, quoted: boolean, variable?: string): void {
    word.literal = false;
    if (variable === undefined || !this.loopVariables.has(variable)) {
      word.known = false;
      if (!quoted || word.text === '') word.mayBeOption = true;
    }
    word.text += UNKNOWN;
  }

  private addCommand(all: Word[]): void {
    let words = all;
    while (words[0]?.plain && KEYWORDS.has(words[0].text)) words = words.slice(1);
    const first = words[0];
    if (!first) return;
    if (first.plain && first.text === 'for') {
      this.addLoop(words);
      return;
    }
    const assignments: SimpleCommand['assignments'] = [];
    while (words[0]?.assignment) {
      assignments.push(words[0].assignment);
      this.assigned.add(words[0].assignment.name);
      words = words.slice(1);
    }
    if (words[0]?.text === 'read' || words[0]?.text === 'export') {
      for (const word of words) this.assigned.add(word.assignment?.name ?? word.text);
    }
    this.commands.push({ assignments, words });
  }

  private addLoop(words: Word[]): void {
    const [, variable, keyword, ...values] = words;
    if (!variable?.plain || !isInertVariable(variable.text) || !keyword?.plain || keyword.text !== 'in') {
      throw new ShellSyntaxError('unsupported for loop');
    }
    if (values.some((value) => hidesSubstitution(value.text))) throw new ShellSyntaxError('unsupported for loop');
    if (values.length > 0 && values.every((value) => value.literal && LOOP_VALUE.test(value.text))) this.loopVariables.add(variable.text);
    else this.assigned.add(variable.text);
  }
}
