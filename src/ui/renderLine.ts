import wrapAnsi from 'wrap-ansi';
import stringWidth from 'string-width';
import { inlineTokens, parseMarkdown, type MarkdownLine } from './markdown.js';
import { theme } from './theme.js';

/**
 * A styled run inside one terminal row. `chrome` marks decoration (rails,
 * borders, icons, labels) that must not be copied or highlighted when the
 * operator drags over it.
 */
export interface SpanStyle {
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dimColor?: boolean;
  inverse?: boolean;
  chrome?: boolean;
}

export interface RenderSpan extends SpanStyle {
  text: string;
}

/**
 * One already-wrapped terminal row. `soft` marks a continuation produced by
 * wrapping a longer logical line, so selection can join it without inserting a
 * newline. This is what makes copied text match the source instead of the
 * terminal grid.
 */
export interface RenderLine {
  spans: RenderSpan[];
  soft?: boolean;
}

export function span(text: string, style: SpanStyle = {}): RenderSpan {
  return { text, ...style };
}

export function lineText(line: RenderLine): string {
  return line.spans.map((part) => part.text).join('');
}

export function lineWidth(line: RenderLine): number {
  return stringWidth(lineText(line));
}

export function spansWidth(spans: readonly RenderSpan[]): number {
  return stringWidth(spans.map((part) => part.text).join(''));
}

export function blankLine(): RenderLine {
  return { spans: [] };
}

/** Split styled spans on explicit newlines, keeping styles on every piece. */
function splitNewlines(spans: readonly RenderSpan[]): RenderSpan[][] {
  const out: RenderSpan[][] = [[]];
  for (const part of spans) {
    const pieces = part.text.split('\n');
    pieces.forEach((text, index) => {
      if (index > 0) out.push([]);
      if (text) out[out.length - 1]!.push({ ...part, text });
    });
  }
  return out;
}

/** Slice styled spans by JavaScript string offsets. */
export function sliceSpans(
  spans: readonly RenderSpan[],
  start: number,
  end: number,
): RenderSpan[] {
  const out: RenderSpan[] = [];
  let position = 0;
  for (const part of spans) {
    const length = part.text.length;
    const from = Math.max(start, position);
    const to = Math.min(end, position + length);
    if (to > from) out.push({ ...part, text: part.text.slice(from - position, to - position) });
    position += length;
  }
  return out;
}

/**
 * Wrap styled spans to `width` display columns. The result mirrors Ink's own
 * wrapping (`wrapAnsi` with trim:false and hard:true), but produces one row per
 * line so selection can map pointer coordinates to characters exactly.
 */
export function wrapLine(spans: readonly RenderSpan[], width: number): RenderLine[] {
  const budget = Math.max(1, Math.trunc(width));
  const out: RenderLine[] = [];
  for (const logical of splitNewlines(spans)) {
    const text = logical.map((part) => part.text).join('');
    if (!text) {
      out.push(blankLine());
      continue;
    }
    const wrapped = wrapAnsi(text, budget, { trim: false, hard: true }).split('\n');
    let offset = 0;
    wrapped.forEach((segment, index) => {
      const next = offset + segment.length;
      out.push({ spans: sliceSpans(logical, offset, next), soft: index > 0 });
      offset = next;
    });
  }
  return out;
}

/** Prepend the same spans to every row of a block. */
export function prefixLines(
  prefix: readonly RenderSpan[],
  lines: readonly RenderLine[],
): RenderLine[] {
  return lines.map((line) => ({
    ...(line.soft ? { soft: true } : {}),
    spans: line.spans.length ? [...prefix, ...line.spans] : [...prefix],
  }));
}

/** Indent every row of a block. Keeps soft-wrap markers intact. */
export function indentLines(lines: readonly RenderLine[], indent: number): RenderLine[] {
  if (indent <= 0) return lines.map((line) => ({ ...line, spans: [...line.spans] }));
  // Layout indentation is visual only. Keeping it out of the copied text makes
  // soft-wrapped paragraphs join cleanly while authored indentation (code,
  // nested lists) stays in the text spans themselves.
  const pad = span(' '.repeat(indent), { chrome: true });
  return lines.map((line) => ({
    ...(line.soft ? { soft: true } : {}),
    spans: line.spans.length ? [pad, ...line.spans] : [pad],
  }));
}

/** Cut a styled run to `width` columns, appending an ellipsis when needed. */
export function truncateSpans(spans: readonly RenderSpan[], width: number): RenderSpan[] {
  const budget = Math.max(0, Math.trunc(width));
  if (spansWidth(spans) <= budget) return spans.map((part) => ({ ...part }));
  const out: RenderSpan[] = [];
  let used = 0;
  for (const part of spans) {
    let text = '';
    for (const character of part.text) {
      const characterWidth = stringWidth(character);
      if (used + characterWidth > budget - 1) break;
      text += character;
      used += characterWidth;
    }
    if (text) out.push({ ...part, text });
    if (used >= budget - 1) break;
  }
  out.push(span('…'));
  return out;
}

/** Append spaces so a row reaches `width` display columns. */
export function padSpans(spans: readonly RenderSpan[], width: number): RenderSpan[] {
  const missing = Math.max(0, Math.trunc(width) - spansWidth(spans));
  return missing > 0
    ? [...spans, span(' '.repeat(missing), { chrome: true })]
    : [...spans];
}

function styledInline(text: string, base: SpanStyle = {}): RenderSpan[] {
  const spans: RenderSpan[] = [];
  for (const token of inlineTokens(text)) {
    switch (token.kind) {
      case 'bold':
        spans.push(span(token.text, { ...base, bold: true }));
        break;
      case 'italic':
        spans.push(span(token.text, { ...base, italic: true }));
        break;
      case 'code':
        spans.push(span(token.text, { ...base, color: base.color ?? theme.success }));
        break;
      case 'link':
        spans.push(span(token.text, { ...base, color: base.color ?? theme.accent, underline: true }));
        if (token.href && token.href !== token.text) {
          spans.push(span(` (${token.href})`, { ...base, color: theme.faint }));
        }
        break;
      default:
        spans.push(span(token.text, base));
        break;
    }
  }
  return spans;
}

/** Turn one parsed Markdown line into styled spans. */
function markdownSpans(line: MarkdownLine, width: number): RenderSpan[] {
  switch (line.kind) {
    case 'blank':
      return [];
    case 'code':
      return [span('│ ', { color: theme.border, chrome: true }), span(line.text || ' ')];
    case 'heading':
      return [
        span(line.text, { bold: true, color: line.level <= 2 ? theme.purple : theme.text }),
      ];
    case 'bullet':
      return [
        span(' '.repeat(line.indent)),
        span('• ', { color: theme.accent }),
        ...styledInline(line.text),
      ];
    case 'quote':
      return [
        span('│ ', { color: theme.border, chrome: true }),
        ...styledInline(line.text, { color: theme.muted }),
      ];
    case 'rule': {
      const ruleWidth = Math.max(8, Math.min(width - 4, 60));
      return [span('─'.repeat(Math.max(1, ruleWidth)), { color: theme.border })];
    }
    default:
      return styledInline(line.text);
  }
}

/** Render a Markdown block as wrapped rows. */
export function markdownLines(text: string, width: number): RenderLine[] {
  const budget = Math.max(1, width);
  const out: RenderLine[] = [];
  for (const line of parseMarkdown(text)) {
    out.push(...wrapLine(markdownSpans(line, budget), budget));
  }
  return out.length ? out : [blankLine()];
}

/** Draw a fixed-width bordered panel with a header, body, and optional footer. */
export function boxedPanel(
  width: number,
  header: readonly RenderSpan[],
  body: readonly RenderLine[],
  footer: readonly RenderLine[] = [],
): RenderLine[] {
  const total = Math.max(4, width);
  const horizontal = '─'.repeat(Math.max(1, total - 2));
  // Inside: one border column, one padding column on each side, then one
  // border column. Keeping this exact makes the right border line up with the
  // top and bottom rules.
  const contentWidth = Math.max(1, total - 4);
  const out: RenderLine[] = [
    { spans: [span(`┌${horizontal}┐`, { color: theme.border, chrome: true })] },
  ];
  const content = (spans: readonly RenderSpan[], soft = false): RenderLine => ({
    ...(soft ? { soft: true } : {}),
    spans: [
      span('│ ', { color: theme.border, chrome: true }),
      ...padSpans(spans, contentWidth),
      span(' │', { color: theme.border, chrome: true }),
    ],
  });
  out.push(content(truncateSpans(header, contentWidth)));
  for (const line of body) out.push(content(line.spans, line.soft));
  for (const line of footer) out.push(content(line.spans, line.soft));
  out.push({ spans: [span(`└${horizontal}┘`, { color: theme.border, chrome: true })] });
  return out;
}
