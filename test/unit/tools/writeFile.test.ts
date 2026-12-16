import { describe, expect, it } from 'vitest';
import { localWritePreview } from '../../../src/tools/executor/fileOps.js';
import { buildWritePreview, MAX_DIFF_INPUT_CHARS } from '../../../src/tools/executor/files.js';

describe('write approval preview', () => {
  it('generates a unified diff for a normal change', () => {
    const preview = buildWritePreview('old value\n', 'new value\n', 'web-01', '/etc/app.conf');
    expect(preview.abbreviated).toBe(false);
    expect(preview.diff).toContain('-old value');
    expect(preview.diff).toContain('+new value');
  });

  it('shows a new file as an addition diff', () => {
    const preview = buildWritePreview('', 'first\nsecond\n', 'web-01', '/tmp/new.conf');
    expect(preview.abbreviated).toBe(false);
    expect(preview.diff).toContain('+first');
    expect(preview.diff).toContain('+second');
  });

  it('replaces a very large diff with a bounded summary', () => {
    const content = `${'x'.repeat(MAX_DIFF_INPUT_CHARS + 1)}\n`;
    const preview = buildWritePreview('', content, 'web-01', '/tmp/large.conf');
    expect(preview.abbreviated).toBe(true);
    expect(preview.diff).toContain('Large change on /tmp/large.conf');
    expect(preview.diff).toContain('Current: new file');
    expect(preview.diff).toContain('--- new content (preview) ---');
    expect(preview.diff).toContain('preview truncated');
    expect(preview.diff.length).toBeLessThan(content.length);
  });

  it('abbreviates when the existing file is too large to diff safely', () => {
    const oldContent = 'y'.repeat(MAX_DIFF_INPUT_CHARS + 1);
    const preview = buildWritePreview(oldContent, 'replacement\n', 'db-01', '/var/lib/db.conf');
    expect(preview.abbreviated).toBe(true);
    expect(preview.diff).toContain('db-01');
    expect(preview.diff).toContain('--- current content (preview) ---');
  });
});

describe('localWritePreview', () => {
  const lines = (prefix: string, count: number): string =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`).join('\n');

  it('shows the sizes and content of a change that is too large to diff', () => {
    const preview = localWritePreview('big.txt', lines('old', 30_000), lines('new', 30_000));
    expect(preview.abbreviated).toBe(true);
    expect(preview.diff).toContain('Large change on big.txt');
    expect(preview.diff).toContain('New: 30000 lines');
    expect(preview.diff).toContain('new0\n');
    expect(preview.diff).toContain('new29999');
  });

  it('does not cut the end of a long diff', () => {
    const preview = localWritePreview('long.txt', '', lines('a fairly long line of text ', 2_000));
    expect(preview.abbreviated).toBe(false);
    expect(preview.diff.length).toBeGreaterThan(20_000);
    expect(preview.diff).toContain('+a fairly long line of text 1999');
  });
});
