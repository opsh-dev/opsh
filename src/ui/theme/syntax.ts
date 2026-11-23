import type { ResolvedTheme, SyntaxStyleDefinition } from './types.js';

const HUE_STEP = 200;

function rule(
  scopes: readonly string[],
  fg: string,
  style: Omit<SyntaxStyleDefinition, 'fg'> = {},
): Record<string, SyntaxStyleDefinition> {
  return Object.fromEntries(scopes.map((scope) => [scope, { fg, ...style }]));
}

/** Generate the Markdown/code style map from the resolved theme tokens. */
export function generateSyntax(
  theme: ResolvedTheme,
  variant: 'transcript' | 'final' = 'transcript',
): Record<string, SyntaxStyleDefinition> {
  const syntax = theme.syntax;
  const markdown = theme.markdown;
  const feedback = theme.text.feedback;
  const heading = variant === 'final' ? feedback.info.base : markdown.heading;
  const strong = variant === 'final' ? theme.hue.accent[HUE_STEP] : markdown.strong;
  const emphasis = variant === 'final' ? theme.text.muted : markdown.emphasis;

  return {
    ...rule(['default'], theme.text.base),
    ...rule(['prompt'], theme.hue.accent[HUE_STEP]),
    ...rule(['extmark.file'], feedback.warning.base, { bold: true }),
    ...rule(['extmark.agent'], theme.categorical[0]?.[HUE_STEP] ?? theme.hue.accent[HUE_STEP], { bold: true }),
    ...rule(
      ['extmark.skill'],
      (theme.categorical[1] ?? theme.categorical[0])?.[HUE_STEP] ?? theme.hue.accent[HUE_STEP],
      { bold: true },
    ),
    ...rule(['extmark.paste'], theme.text.base, {
      bg: feedback.warning.base,
      bold: true,
    }),
    ...rule(['comment', 'comment.documentation'], syntax.comment, { italic: true }),
    ...rule(['string', 'symbol', 'character.special', 'character'], syntax.string),
    ...rule(['number', 'boolean', 'constant', 'float'], syntax.number),
    ...rule(
      ['keyword.return', 'keyword.conditional', 'keyword.repeat', 'keyword.coroutine'],
      syntax.keyword,
      { italic: true },
    ),
    ...rule(['keyword.type'], syntax.type, { bold: true, italic: true }),
    ...rule(['keyword.function', 'function.method'], syntax.function),
    ...rule(['keyword'], syntax.keyword, { italic: true }),
    ...rule(
      ['keyword.import', 'string.escape', 'string.regexp', 'tag.attribute', 'keyword.export'],
      syntax.keyword,
    ),
    ...rule(
      ['operator', 'keyword.operator', 'punctuation.delimiter', 'keyword.conditional.ternary'],
      syntax.operator,
    ),
    ...rule(
      [
        'variable',
        'variable.parameter',
        'function.method.call',
        'function.call',
        'property',
        'parameter',
        'field',
      ],
      syntax.variable,
    ),
    ...rule(['variable.member', 'function', 'constructor'], syntax.function),
    ...rule(['type', 'module', 'class', 'namespace'], syntax.type),
    ...rule(['type.definition'], syntax.type, { bold: true }),
    ...rule(['punctuation', 'punctuation.bracket'], syntax.punctuation),
    ...rule(
      [
        'variable.builtin',
        'type.builtin',
        'function.builtin',
        'module.builtin',
        'constant.builtin',
        'variable.super',
      ],
      feedback.error.base,
    ),
    ...rule(['keyword.directive', 'keyword.modifier', 'keyword.exception'], syntax.keyword, {
      italic: true,
    }),
    ...rule(['punctuation.special', 'tag.delimiter'], syntax.operator),
    ...rule(
      [
        'markup.heading',
        'markup.heading.2',
        'markup.heading.3',
        'markup.heading.4',
        'markup.heading.5',
        'markup.heading.6',
      ],
      heading,
      { bold: true },
    ),
    ...rule(['markup.heading.1'], heading, { bold: true, underline: true }),
    ...rule(['markup.bold', 'markup.strong'], strong, { bold: true }),
    ...rule(['markup.italic'], emphasis, { italic: true }),
    ...rule(['markup.list'], markdown.listItem),
    ...rule(['markup.quote'], markdown.blockQuote, { italic: true }),
    ...rule(['markup.raw', 'markup.raw.block'], markdown.code),
    ...rule(['markup.raw.inline'], markdown.code, { bg: theme.background.base }),
    ...rule(['markup.link', 'markup.link.url', 'string.special', 'string.special.url'], markdown.link, {
      underline: true,
    }),
    ...rule(['markup.link.label'], markdown.linkText, { underline: true }),
    ...rule(['label'], markdown.linkText),
    ...rule(['spell', 'nospell'], theme.text.base),
    ...rule(['markup.underline'], theme.text.base, { underline: true }),
    ...rule(['comment.error'], feedback.error.base, { italic: true, bold: true }),
    ...rule(['comment.warning'], feedback.warning.base, { italic: true, bold: true }),
    ...rule(['comment.todo', 'comment.note'], feedback.info.base, { italic: true, bold: true }),
    ...rule(['attribute', 'annotation'], feedback.warning.base),
    ...rule(['tag'], feedback.error.base),
    ...rule(['markup.strikethrough', 'markup.list.unchecked', 'debug'], theme.text.muted, {
      strikethrough: true,
    }),
    ...rule(['markup.list.checked'], feedback.success.base),
    ...rule(['diff.plus'], theme.diff.text.added, { bg: theme.diff.background.added }),
    ...rule(['diff.minus'], theme.diff.text.removed, { bg: theme.diff.background.removed }),
    ...rule(['diff.delta'], theme.diff.text.context, { bg: theme.diff.background.context }),
    ...rule(['error'], feedback.error.base, { bold: true }),
    ...rule(['warning'], feedback.warning.base, { bold: true }),
    ...rule(['info'], feedback.info.base),
  };
}
