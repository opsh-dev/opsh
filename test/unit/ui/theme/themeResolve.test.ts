import { describe, expect, it } from 'vitest';
import {
  parseThemeDocument,
  resolveThemeDocument,
  themeDocumentFor,
  themeModes,
  type ThemeDocument,
} from '../../../../src/ui/theme.js';

function cloneDefault(): ThemeDocument {
  return structuredClone(themeDocumentFor('opsh'));
}

describe('v2 theme resolution', () => {
  it('falls back to the mode a document provides', () => {
    const document = cloneDefault();
    expect(themeModes(document)).toEqual(['dark']);
    expect(resolveThemeDocument(document, 'light').mode).toBe('dark');
  });

  it('resolves hue aliases and token references', () => {
    const document = cloneDefault();
    const dark = document.dark!;
    dark.hue.alias = '$hue.accent';
    document.base.text = {
      ...document.base.text,
      base: '$hue.alias.200',
    };
    const resolved = resolveThemeDocument(document, 'dark');
    expect(resolved.text.base).toBe(resolved.hue.accent[200]);
  });

  it('rejects circular color references', () => {
    const document = cloneDefault();
    document.base.text = {
      ...document.base.text,
      base: '$text.muted',
      muted: '$text.base',
    };
    expect(() => parseThemeDocument(document, 'cycle')).toThrow(/Circular theme reference/);
  });

  it('rejects missing hue references', () => {
    const document = cloneDefault();
    document.base.text = {
      ...document.base.text,
      base: '$hue.missing.200',
    };
    expect(() => parseThemeDocument(document, 'missing')).toThrow(/was not found/);
  });

  it('rejects documents without a mode', () => {
    const document = cloneDefault();
    delete document.dark;
    expect(() => parseThemeDocument(document, 'empty')).toThrow(/dark or light mode/);
  });
});
