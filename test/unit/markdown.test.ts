import { describe, expect, it } from 'vitest';
import {
  inlineTokens,
  parseMarkdown,
  type MarkdownLine,
} from '../../src/ui/markdown.js';
import { markdownLines } from '../../src/ui/renderLine.js';
import { itemHeight } from '../../src/ui/transcriptLayout.js';

function kinds(lines: MarkdownLine[]): string[] {
  return lines.map((line) => line.kind);
}

function plainText(lines: MarkdownLine[]): string[] {
  return lines.map((line) => ('text' in line ? line.text : ''));
}

describe('Markdown block parsing', () => {
  it('classifies common assistant Markdown lines', () => {
    const lines = parseMarkdown(
      ['# Title', '', '- first', '  - nested', '> quoted', '---', 'plain'].join('\n'),
    );
    expect(kinds(lines)).toEqual([
      'heading',
      'blank',
      'bullet',
      'bullet',
      'quote',
      'rule',
      'text',
    ]);
    expect(lines[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Title' });
    expect(lines[2]).toMatchObject({ kind: 'bullet', indent: 0, marker: '• ', text: 'first' });
    expect(lines[3]).toMatchObject({ kind: 'bullet', indent: 2, marker: '• ', text: 'nested' });
    expect(lines[4]).toMatchObject({ kind: 'quote', text: 'quoted' });
    expect(lines[6]).toMatchObject({ kind: 'text', text: 'plain' });
  });

  it('parses ordered and nested lists with their numbers', () => {
    const lines = parseMarkdown('1. first\n2. second\n   1. nested');
    expect(lines.map((line) => (line.kind === 'bullet' ? line.marker : ''))).toEqual([
      '1. ',
      '2. ',
      '1. ',
    ]);
    expect(lines.map((line) => (line.kind === 'bullet' ? line.indent : -1))).toEqual([0, 0, 3]);
  });

  it('renders task list markers', () => {
    expect(parseMarkdown('- [x] done\n- [ ] todo')).toEqual([
      {
        kind: 'bullet',
        indent: 0,
        marker: '☑ ',
        text: 'done',
        inline: [{ kind: 'text', text: 'done' }],
      },
      {
        kind: 'bullet',
        indent: 0,
        marker: '☐ ',
        text: 'todo',
        inline: [{ kind: 'text', text: 'todo' }],
      },
    ]);
  });

  it('keeps fenced code as code and hides the fences', () => {
    expect(parseMarkdown('before\n```bash\necho ok\n```\nafter')).toEqual([
      { kind: 'text', text: 'before', inline: [{ kind: 'text', text: 'before' }] },
      { kind: 'code', text: 'echo ok' },
      { kind: 'text', text: 'after', inline: [{ kind: 'text', text: 'after' }] },
    ]);
  });

  it('parses pipe tables with alignment and rows', () => {
    expect(
      parseMarkdown(
        ['| Name | Status | Hosts |', '| :--- | :---: | ---: |', '| web-01 | online | 2 |'].join(
          '\n',
        ),
      ),
    ).toEqual([
      {
        kind: 'table',
        header: ['Name', 'Status', 'Hosts'],
        align: ['left', 'center', 'right'],
        rows: [['web-01', 'online', '2']],
      },
    ]);
  });

  it('does not treat pipe text as a table without a delimiter row', () => {
    expect(plainText(parseMarkdown('a | b'))).toEqual(['a | b']);
  });

  it('keeps table-looking text inside fences as code', () => {
    expect(parseMarkdown('```\n| a | b |\n| --- | --- |\n```')).toEqual([
      { kind: 'code', text: '| a | b |' },
      { kind: 'code', text: '| --- | --- |' },
    ]);
  });

  it('parses setext headings and nested blockquotes', () => {
    expect(parseMarkdown('Title\n=====')).toEqual([
      {
        kind: 'heading',
        level: 1,
        text: 'Title',
        inline: [{ kind: 'text', text: 'Title' }],
      },
    ]);
    expect(parseMarkdown('> outer\n> > inner')).toEqual([
      { kind: 'quote', text: 'outer', inline: [{ kind: 'text', text: 'outer' }] },
      { kind: 'quote', text: 'inner', inline: [{ kind: 'text', text: 'inner' }] },
    ]);
  });
});

describe('Markdown inline parsing', () => {
  it('splits inline styles and leaves partial markup as text', () => {
    expect(
      inlineTokens('use **bold**, `code`, *italic*, and [docs](https://example.test)'),
    ).toEqual([
      { kind: 'text', text: 'use ' },
      { kind: 'bold', text: 'bold' },
      { kind: 'text', text: ', ' },
      { kind: 'code', text: 'code' },
      { kind: 'text', text: ', ' },
      { kind: 'italic', text: 'italic' },
      { kind: 'text', text: ', and ' },
      { kind: 'link', text: 'docs', href: 'https://example.test' },
    ]);
    expect(inlineTokens('streaming **partial')).toEqual([
      { kind: 'text', text: 'streaming **partial' },
    ]);
    expect(inlineTokens('2 * 3 * 4')).toEqual([{ kind: 'text', text: '2 * 3 * 4' }]);
  });

  it('keeps intraword underscores literal', () => {
    expect(inlineTokens('snake_case_name and enable_ssl_on_lb')).toEqual([
      { kind: 'text', text: 'snake_case_name and enable_ssl_on_lb' },
    ]);
  });

  it('honors backslash escapes', () => {
    expect(inlineTokens('literal \\*not italic\\* and \\`tick\\`')).toEqual([
      { kind: 'text', text: 'literal *not italic* and `tick`' },
    ]);
  });

  it('nests code inside emphasis and keeps bold plus italic', () => {
    expect(inlineTokens('**bold with `code` inside** and ***both***')).toEqual([
      { kind: 'bold', text: 'bold with ' },
      { kind: 'code', text: 'code', bold: true },
      { kind: 'bold', text: ' inside' },
      { kind: 'text', text: ' and ' },
      { kind: 'bold', text: 'both', italic: true },
    ]);
  });

  it('decodes character references outside code spans', () => {
    expect(inlineTokens('a &amp; b &lt;tag&gt;')).toEqual([
      { kind: 'text', text: 'a & b <tag>' },
    ]);
    expect(inlineTokens('`&amp;`')).toEqual([{ kind: 'code', text: '&amp;' }]);
  });

  it('resolves inline, autolinks, and reference links', () => {
    expect(inlineTokens('see <https://example.com> and https://bare.example')).toEqual([
      { kind: 'text', text: 'see ' },
      { kind: 'link', text: 'https://example.com', href: 'https://example.com' },
      { kind: 'text', text: ' and ' },
      { kind: 'link', text: 'https://bare.example', href: 'https://bare.example' },
    ]);
    // Reference definitions are resolved by the block lexer.
    expect(parseMarkdown('[docs][1]\n\n[1]: https://example.test')).toEqual([
      {
        kind: 'text',
        text: 'docs',
        inline: [{ kind: 'link', text: 'docs', href: 'https://example.test' }],
      },
      { kind: 'blank' },
    ]);
  });

  it('marks strikethrough text', () => {
    expect(inlineTokens('~~gone~~')).toEqual([{ kind: 'strike', text: 'gone' }]);
  });
});

describe('Markdown geometry', () => {
  const table = '| A | B |\n| --- | --- |\n| one two three four five | six |';

  it('counts every wrapped table row', () => {
    // Transcript blocks inset the body by four columns, so height uses width 20.
    const rendered = markdownLines(table, 20);
    // The old estimator assumed rows + 4 (five rows) and undercounted wrapped cells.
    expect(rendered.length).toBeGreaterThan(5);
    expect(itemHeight({ id: 'a', kind: 'assistant', text: table, at: 0 }, 24, false)).toBe(
      1 + rendered.length,
    );
  });

  it('applies nested inline styles to rendered spans', () => {
    const spans = markdownLines('**bold `code`** and ~~gone~~', 40)[0]!.spans;
    expect(spans.find((part) => part.text === 'code')).toMatchObject({ bold: true });
    expect(spans.find((part) => part.text === 'gone')).toMatchObject({
      strikethrough: true,
      dimColor: true,
    });
  });

  it('renders list markers and nested indentation', () => {
    const rows = markdownLines('1. first\n2. second\n   - nested', 40).map((line) =>
      line.spans.map((part) => part.text).join(''),
    );
    expect(rows).toEqual(['1. first', '2. second', '   • nested']);
  });
});
