import { describe, expect, it } from 'vitest';
import { inlineTokens, parseMarkdown } from '../../src/ui/markdown.js';

describe('Markdown rendering helpers', () => {
  it('classifies common assistant Markdown lines', () => {
    const lines = parseMarkdown(
      ['# Title', '', '- first', '  - nested', '> quoted', '---', 'plain'].join('\n'),
    );
    expect(lines).toEqual([
      { kind: 'heading', level: 1, text: 'Title' },
      { kind: 'blank' },
      { kind: 'bullet', indent: 0, text: 'first' },
      { kind: 'bullet', indent: 2, text: 'nested' },
      { kind: 'quote', text: 'quoted' },
      { kind: 'rule' },
      { kind: 'text', text: 'plain' },
    ]);
  });

  it('keeps fenced code as code and hides the fences', () => {
    const lines = parseMarkdown('before\n```bash\necho ok\n```\nafter');
    expect(lines).toEqual([
      { kind: 'text', text: 'before' },
      { kind: 'code', text: 'echo ok' },
      { kind: 'text', text: 'after' },
    ]);
  });

  it('parses pipe tables with alignment and rows', () => {
    const lines = parseMarkdown(
      ['| Name | Status | Hosts |', '| :--- | :---: | ---: |', '| web-01 | online | 2 |'].join('\n'),
    );
    expect(lines).toEqual([
      {
        kind: 'table',
        header: ['Name', 'Status', 'Hosts'],
        align: ['left', 'center', 'right'],
        rows: [['web-01', 'online', '2']],
      },
    ]);
  });

  it('does not treat pipe text as a table without a delimiter row', () => {
    expect(parseMarkdown('a | b')).toEqual([{ kind: 'text', text: 'a | b' }]);
  });

  it('keeps table-looking text inside fences as code', () => {
    expect(parseMarkdown('```\n| a | b |\n| --- | --- |\n```')).toEqual([
      { kind: 'code', text: '| a | b |' },
      { kind: 'code', text: '| --- | --- |' },
    ]);
  });

  it('splits inline styles and leaves partial markup as text', () => {
    expect(inlineTokens('use **bold**, `code`, *italic*, and [docs](https://example.test)')).toEqual([
      { kind: 'text', text: 'use ' },
      { kind: 'bold', text: 'bold' },
      { kind: 'text', text: ', ' },
      { kind: 'code', text: 'code' },
      { kind: 'text', text: ', ' },
      { kind: 'italic', text: 'italic' },
      { kind: 'text', text: ', and ' },
      { kind: 'link', text: 'docs', href: 'https://example.test' },
    ]);
    expect(inlineTokens('streaming **partial')).toEqual([{ kind: 'text', text: 'streaming **partial' }]);
    expect(inlineTokens('2 * 3 * 4')).toEqual([{ kind: 'text', text: '2 * 3 * 4' }]);
  });
});
