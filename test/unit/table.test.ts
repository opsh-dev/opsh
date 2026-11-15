import { describe, expect, it } from 'vitest';
import stringWidth from 'string-width';
import { markdownLines } from '../../src/ui/renderLine.js';
import { extractSelection } from '../../src/ui/selection.js';

const table = ['| Name | Status |', '| :--- | ---: |', '| web-01 | ok |'].join('\n');

function texts(width: number): string[] {
  return markdownLines(table, width).map((line) =>
    line.spans.map((part) => part.text).join(''),
  );
}

describe('Markdown table rendering', () => {
  it('draws a bordered table with a header and body', () => {
    const rows = texts(40);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatch(/^┌/);
    expect(rows[1]).toContain('Name');
    expect(rows[2]).toMatch(/^├/);
    expect(rows[3]).toContain('web-01');
    expect(rows[4]).toMatch(/^└/);
    for (const row of rows) expect(stringWidth(row)).toBeLessThanOrEqual(40);
  });

  it('fits the table to the available width by wrapping cells', () => {
    const rows = texts(24);
    for (const row of rows) expect(stringWidth(row)).toBeLessThanOrEqual(24);
    expect(rows.join('\n')).toContain('web-01');
  });

  it('falls back to pipe-separated rows when a grid cannot fit', () => {
    const rows = texts(8);
    expect(rows[0]).toContain('|');
    expect(rows.join('\n')).toContain('web-01');
  });

  it('copies table cells without the border characters', () => {
    const lines = markdownLines(table, 40);
    const text = extractSelection(lines, {
      anchor: { line: 0, column: 0 },
      focus: { line: lines.length - 1, column: 40 },
    });
    expect(text).toContain('Name');
    expect(text).toContain('Status');
    expect(text).toContain('web-01');
    expect(text).toContain('ok');
    expect(text).not.toContain('│');
  });
});
