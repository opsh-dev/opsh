import { Lexer, type Token, type Tokens } from 'marked';

export type InlineKind = 'text' | 'bold' | 'italic' | 'code' | 'link' | 'strike';

export interface InlineToken {
  kind: InlineKind;
  text: string;
  href?: string;
  /** Inherited styling for nested markup, e.g. code inside bold. */
  bold?: boolean;
  italic?: boolean;
}

export type TableAlign = 'left' | 'center' | 'right';

export type MarkdownLine =
  | { kind: 'blank' }
  | { kind: 'code'; text: string }
  | { kind: 'heading'; level: number; text: string; inline: InlineToken[] }
  | {
      kind: 'bullet';
      indent: number;
      /** Rendered marker including its trailing space, e.g. `• ` or `1. `. */
      marker: string;
      text: string;
      inline: InlineToken[];
    }
  | { kind: 'quote'; text: string; inline: InlineToken[] }
  | { kind: 'rule' }
  | { kind: 'table'; header: string[]; align: TableAlign[]; rows: string[][] }
  | { kind: 'text'; text: string; inline: InlineToken[] };

const MARKED_OPTIONS = { gfm: true, breaks: false } as const;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
};

/** Decode the character references CommonMark defines. Code spans are left alone. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g,
    (whole, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const code = Number.parseInt(body.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      if (body.startsWith('#')) {
        const code = Number.parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return NAMED_ENTITIES[body] ?? whole;
    },
  );
}

interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
}

/** Only carry styles the token kind does not already imply. */
function extraFlags(kind: InlineKind, style: InlineStyle): Pick<InlineToken, 'bold' | 'italic'> {
  return {
    ...(style.bold && kind !== 'bold' ? { bold: true } : {}),
    ...(style.italic && kind !== 'italic' ? { italic: true } : {}),
  };
}

/** Pick the token kind for plain text under the current nested style. */
function kindOf(style: InlineStyle): InlineKind {
  if (style.strike) return 'strike';
  if (style.bold) return 'bold';
  if (style.italic) return 'italic';
  return 'text';
}

function sameStyle(left: InlineToken, right: InlineToken): boolean {
  return (
    left.kind === right.kind &&
    left.href === right.href &&
    Boolean(left.bold) === Boolean(right.bold) &&
    Boolean(left.italic) === Boolean(right.italic)
  );
}

function appendToken(out: InlineToken[], token: InlineToken): void {
  if (!token.text) return;
  const previous = out[out.length - 1];
  if (previous && sameStyle(previous, token)) {
    previous.text += token.text;
    return;
  }
  out.push(token);
}

/** Flatten marked's nested inline tokens into the small style model used by the TUI. */
function collectInline(
  tokens: readonly Token[] | undefined,
  style: InlineStyle,
  out: InlineToken[] = [],
): InlineToken[] {
  if (!tokens) return out;
  for (const token of tokens) {
    switch (token.type) {
      case 'strong':
        collectInline(token.tokens, { ...style, bold: true }, out);
        break;
      case 'em':
        collectInline(token.tokens, { ...style, italic: true }, out);
        break;
      case 'del':
        collectInline(token.tokens, { ...style, strike: true }, out);
        break;
      case 'codespan':
        // Code spans are literal: entities and markup inside them stay as-is.
        appendToken(out, { kind: 'code', text: token.text, ...extraFlags('code', style) });
        break;
      case 'link':
        appendToken(out, {
          kind: 'link',
          text: decodeEntities(plainText(token.tokens) || token.text),
          href: token.href,
          ...extraFlags('link', style),
        });
        break;
      case 'image':
        appendToken(out, {
          kind: 'link',
          text: decodeEntities(plainText(token.tokens) || token.text || token.href),
          href: token.href,
          ...extraFlags('link', style),
        });
        break;
      case 'br':
        appendToken(out, {
          kind: kindOf(style),
          text: '\n',
          ...extraFlags(kindOf(style), style),
        });
        break;
      case 'escape':
        appendToken(out, {
          kind: kindOf(style),
          text: decodeEntities(token.text),
          ...extraFlags(kindOf(style), style),
        });
        break;
      case 'html':
        appendToken(out, {
          kind: kindOf(style),
          text: token.raw ?? token.text ?? '',
          ...extraFlags(kindOf(style), style),
        });
        break;
      case 'checkbox':
        // Task markers are rendered once from the list item, not inline.
        break;
      default: {
        const maybe = token as { tokens?: Token[]; text?: string };
        if (maybe.tokens && maybe.tokens.length > 0) {
          collectInline(maybe.tokens, style, out);
          break;
        }
        const text = typeof maybe.text === 'string' ? maybe.text : '';
        appendToken(out, {
          kind: kindOf(style),
          text: decodeEntities(text),
          ...extraFlags(kindOf(style), style),
        });
        break;
      }
    }
  }
  return out;
}

/** Plain text of an inline token list, used for link labels and line sizing. */
function plainText(tokens: readonly Token[] | undefined): string {
  if (!tokens) return '';
  let text = '';
  for (const token of tokens) {
    if (token.type === 'br') {
      text += ' ';
      continue;
    }
    const maybe = token as { type: string; tokens?: Token[]; text?: string };
    if (maybe.tokens && maybe.tokens.length > 0 && maybe.type !== 'codespan') {
      text += plainText(maybe.tokens);
      continue;
    }
    if (typeof maybe.text === 'string') text += maybe.text;
  }
  return text;
}

function lineText(tokens: readonly InlineToken[]): string {
  return tokens.map((token) => token.text).join('');
}

/** Split inline runs on hard line breaks while preserving style on each piece. */
function splitInlineLines(tokens: readonly InlineToken[]): InlineToken[][] {
  const lines: InlineToken[][] = [[]];
  for (const token of tokens) {
    const pieces = token.text.split('\n');
    pieces.forEach((piece, index) => {
      if (index > 0) lines.push([]);
      if (piece) lines[lines.length - 1]!.push({ ...token, text: piece });
    });
  }
  return lines;
}

function emitInlineLines(
  tokens: readonly InlineToken[],
  kind: 'text' | 'quote',
  out: MarkdownLine[],
): void {
  if (tokens.length === 0) return;
  for (const line of splitInlineLines(tokens)) {
    out.push({ kind, text: lineText(line), inline: line });
  }
}

function inlineFrom(token: Token): InlineToken[] {
  const maybe = token as { tokens?: Token[]; text?: string };
  if (maybe.tokens && maybe.tokens.length > 0) return collectInline(maybe.tokens, {});
  return collectInline(
    Lexer.lexInline(typeof maybe.text === 'string' ? maybe.text : '', MARKED_OPTIONS),
    {},
  );
}

function emitBlockquote(tokens: readonly Token[], out: MarkdownLine[]): void {
  for (const child of tokens) {
    if (child.type === 'paragraph' || child.type === 'text') {
      emitInlineLines(inlineFrom(child), 'quote', out);
      continue;
    }
    if (child.type === 'heading') {
      emitInlineLines(collectInline(child.tokens, {}), 'quote', out);
      continue;
    }
    if (child.type === 'space') {
      out.push({ kind: 'blank' });
      continue;
    }
    if (child.type === 'blockquote') {
      emitBlockquote((child as Tokens.Blockquote).tokens, out);
      continue;
    }
    emitBlock(child, 0, out);
  }
}

function emitListItemText(
  token: Token,
  indent: number,
  marker: string,
  out: MarkdownLine[],
): boolean {
  const inline = inlineFrom(token);
  const lines = splitInlineLines(inline);
  let emitted = false;
  for (const line of lines) {
    // A leading blank line is an artifact of the list-item token shape.
    if (!emitted && line.length === 0) continue;
    out.push({
      kind: 'bullet',
      indent,
      marker: emitted ? ' '.repeat(marker.length) : marker,
      text: lineText(line),
      inline: line,
    });
    emitted = true;
  }
  return emitted;
}

function emitList(list: Tokens.List, indent: number, out: MarkdownLine[]): void {
  const start = typeof list.start === 'number' ? list.start : 1;
  list.items.forEach((item, index) => {
    const marker = item.task
      ? item.checked
        ? '☑ '
        : '☐ '
      : list.ordered
        ? `${start + index}. `
        : '• ';
    let emitted = false;
    for (const child of item.tokens) {
      if (child.type === 'checkbox') continue;
      if (child.type === 'list') {
        emitList(child as Tokens.List, indent + marker.length, out);
        continue;
      }
      if (child.type === 'paragraph' || child.type === 'text') {
        emitted = emitListItemText(child, indent, marker, out) || emitted;
        continue;
      }
      // Code or a quote inside a list item keeps its own block styling.
      emitBlock(child, indent + marker.length, out);
      emitted = true;
    }
    if (!emitted) {
      out.push({ kind: 'bullet', indent, marker, text: '', inline: [] });
    }
  });
}

function emitBlock(token: Token, indent: number, out: MarkdownLine[]): void {
  switch (token.type) {
    case 'space':
      out.push({ kind: 'blank' });
      break;
    case 'paragraph':
      emitInlineLines(collectInline((token as Tokens.Paragraph).tokens, {}), 'text', out);
      break;
    case 'text':
      emitInlineLines(inlineFrom(token), 'text', out);
      break;
    case 'heading': {
      const heading = token as Tokens.Heading;
      const inline = collectInline(heading.tokens, {});
      out.push({ kind: 'heading', level: heading.depth, text: lineText(inline), inline });
      break;
    }
    case 'hr':
      out.push({ kind: 'rule' });
      break;
    case 'code': {
      const body = (token as Tokens.Code).text.replace(/\n$/, '');
      for (const line of body.split('\n')) out.push({ kind: 'code', text: line });
      break;
    }
    case 'blockquote':
      emitBlockquote((token as Tokens.Blockquote).tokens, out);
      break;
    case 'list':
      emitList(token as Tokens.List, indent, out);
      break;
    case 'table': {
      const table = token as Tokens.Table;
      const align = table.header.map(
        (cell, index) => (cell.align ?? table.align[index] ?? 'left') as TableAlign,
      );
      out.push({
        kind: 'table',
        header: table.header.map((cell) => cell.text.trim()),
        align,
        rows: table.rows.map((row) => row.map((cell) => cell.text.trim())),
      });
      break;
    }
    case 'html': {
      const body = (token as Tokens.HTML).text.replace(/\n$/, '');
      for (const line of body.split('\n')) {
        out.push({ kind: 'text', text: line, inline: [{ kind: 'text', text: line }] });
      }
      break;
    }
    case 'def':
    case 'checkbox':
      // Link definitions are metadata; tasks are handled by the list item.
      break;
    default: {
      const maybe = token as { tokens?: Token[]; text?: string };
      if (maybe.tokens && maybe.tokens.length > 0) {
        for (const child of maybe.tokens) emitBlock(child, indent, out);
      } else if (typeof maybe.text === 'string' && maybe.text) {
        for (const line of maybe.text.replace(/\n$/, '').split('\n')) {
          out.push({ kind: 'text', text: line, inline: [{ kind: 'text', text: line }] });
        }
      }
      break;
    }
  }
}

/** Parse inline Markdown (one line, no block structure). */
export function inlineTokens(text: string): InlineToken[] {
  if (!text) return [];
  return collectInline(Lexer.lexInline(text.replace(/\r\n/g, '\n'), MARKED_OPTIONS), {});
}

/** Classify assistant output into a small, terminal-friendly subset of Markdown. */
export function parseMarkdown(text: string): MarkdownLine[] {
  const tokens = Lexer.lex(text.replace(/\r\n/g, '\n'), MARKED_OPTIONS);
  const result: MarkdownLine[] = [];
  for (const token of tokens) emitBlock(token, 0, result);
  return result;
}
