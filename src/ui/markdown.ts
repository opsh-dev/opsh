export type InlineKind = 'text' | 'bold' | 'italic' | 'code' | 'link';

export interface InlineToken {
  kind: InlineKind;
  text: string;
  href?: string;
}

export type MarkdownLine =
  | { kind: 'blank' }
  | { kind: 'code'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'bullet'; indent: number; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' }
  | { kind: 'text'; text: string };

const INLINE_PATTERN = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\n]+\*|_[^_\n]+_|\[[^\]]+\]\([^)]+\))/g;

/** Split one line into styled spans. Unknown or partial markup is left as text. */
export function inlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;

  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ kind: 'text', text: text.slice(last, index) });
    const value = match[0];
    if (value.startsWith('**') || value.startsWith('__')) {
      tokens.push({ kind: 'bold', text: value.slice(2, -2) });
    } else if (value.startsWith('`')) {
      tokens.push({ kind: 'code', text: value.slice(1, -1) });
    } else if (value.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(value);
      if (link) tokens.push({ kind: 'link', text: link[1] ?? '', href: link[2] ?? '' });
      else tokens.push({ kind: 'text', text: value });
    } else {
      const inner = value.slice(1, -1);
      // `2 * 3 * 4` is arithmetic, not emphasis. A delimiter cannot open or
      // close with whitespace.
      if (!inner.trim() || inner !== inner.trim()) tokens.push({ kind: 'text', text: value });
      else tokens.push({ kind: 'italic', text: inner });
    }
    last = index + value.length;
  }

  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) });

  // Merge adjacent plain spans so callers render as few Text nodes as possible.
  const merged: InlineToken[] = [];
  for (const token of tokens) {
    const previous = merged[merged.length - 1];
    if (previous?.kind === 'text' && token.kind === 'text') previous.text += token.text;
    else merged.push(token);
  }
  return merged;
}

/** Classify assistant output into a small, terminal-friendly subset of Markdown. */
export function parseMarkdown(text: string): MarkdownLine[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const result: MarkdownLine[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      result.push({ kind: 'code', text: line });
      continue;
    }
    if (!line.trim()) {
      result.push({ kind: 'blank' });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      result.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.replace(/\s+#+\s*$/, '') });
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      result.push({ kind: 'rule' });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      result.push({ kind: 'quote', text: quote[1] ?? '' });
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      result.push({ kind: 'bullet', indent: bullet[1]!.length, text: bullet[2] ?? '' });
      continue;
    }
    result.push({ kind: 'text', text: line });
  }

  return result;
}
