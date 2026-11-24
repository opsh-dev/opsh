import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_ID,
  contrastRatio,
  generateSyntax,
  isThemeId,
  policyColor,
  riskColor,
  themeModelFor,
  themes,
  toneColor,
  type ResolvedTheme,
} from '../../../../src/ui/theme.js';

function flattenColors(
  value: unknown,
  prefix = '',
): Array<{ path: string; value: string }> {
  if (typeof value === 'string') {
    return prefix === 'mode' ? [] : [{ path: prefix, value }];
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    flattenColors(child, prefix ? `${prefix}.${key}` : key),
  );
}

const BUILTINS = themes().filter((entry) => entry.source === 'builtin');
const EXPECTED_PATHS = flattenColors(BUILTINS[0]!.model)
  .map((entry) => entry.path)
  .sort();

function tokenValues(theme: ResolvedTheme): string[] {
  return flattenColors(theme).map((entry) => entry.value);
}

describe('color themes', () => {
  it('offers complete palettes with unique ids and one shape', () => {
    expect(BUILTINS.length).toBeGreaterThanOrEqual(5);
    expect(BUILTINS.length).toBeLessThanOrEqual(8);
    expect(new Set(themes().map((entry) => entry.id)).size).toBe(themes().length);
    for (const entry of BUILTINS) {
      expect(entry.label.trim()).not.toBe('');
      expect(entry.description.trim()).not.toBe('');
      expect(flattenColors(entry.model).map((token) => token.path).sort()).toEqual(EXPECTED_PATHS);
      for (const color of tokenValues(entry.model)) {
        expect(color === 'transparent' || /^#[0-9a-f]{6}$/i.test(color)).toBe(true);
      }
    }
  });

  it('includes the default dark, light, minimal, and terminal themes', () => {
    expect(isThemeId(DEFAULT_THEME_ID)).toBe(true);
    expect(isThemeId('light')).toBe(true);
    expect(isThemeId('minimal')).toBe(true);
    expect(isThemeId('system')).toBe(true);
    expect(isThemeId('unknown')).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
  });

  it('resolves immutable token sets by id', () => {
    const light = themeModelFor('light');
    expect(light.background.base).toBe('#fafafa');
    expect(themeModelFor('light')).toBe(light);
    expect(themeModelFor(DEFAULT_THEME_ID).hue.accent[200]).not.toBe(light.hue.accent[200]);
  });

  it('keeps text and operational colors readable', () => {
    for (const entry of BUILTINS) {
      const theme = entry.model;
      expect(contrastRatio(theme.text.base, theme.background.base)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(theme.text.muted, theme.background.raised.base)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme.text.faint, theme.background.raised.base)).toBeGreaterThanOrEqual(4.5);
      for (const color of [
        theme.text.feedback.success.base,
        theme.text.feedback.warning.base,
        theme.text.feedback.error.base,
        theme.text.feedback.info.base,
        theme.hue.accent[200],
        policyColor(theme, 'plan'),
        policyColor(theme, 'build'),
      ]) {
        expect(contrastRatio(color, theme.background.raised.base)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('derives policy, risk, and tone from the v2 model', () => {
    const light = themeModelFor('light');
    expect(policyColor(light, 'plan')).toBe(light.hue.plan![200]);
    expect(policyColor(light, 'build')).toBe(light.hue.build![200]);
    expect(riskColor(light, 'destructive')).toBe(light.text.feedback.error.base);
    expect(riskColor(light, 'modifying')).toBe(light.text.feedback.warning.base);
    expect(riskColor(light, 'read-only')).toBe(light.text.feedback.info.base);
    expect(riskColor(light, undefined)).toBe(light.text.muted);
    expect(toneColor(light, 'error')).toBe(light.text.feedback.error.base);
    expect(toneColor(light, 'warn')).toBe(light.text.feedback.warning.base);
    expect(toneColor(light, 'success')).toBe(light.text.feedback.success.base);
    expect(toneColor(light, 'info')).toBe(light.text.feedback.info.base);
  });

  it('generates syntax and markdown styles from resolved tokens', () => {
    const light = themeModelFor('light');
    const syntax = generateSyntax(light);
    expect(syntax.default).toEqual({ fg: light.text.base });
    expect(syntax.keyword).toEqual({ fg: light.syntax.keyword, italic: true });
    expect(syntax['markup.heading']).toEqual({ fg: light.markdown.heading, bold: true });
    expect(generateSyntax(light, 'final')['markup.heading']).toEqual({
      fg: light.text.feedback.info.base,
      bold: true,
    });
  });

  it('resolves surfaces and stateful action colors', () => {
    const dialog = themeModelFor(DEFAULT_THEME_ID).surface('dialog');
    const footer = themeModelFor(DEFAULT_THEME_ID).surface('dialog.footer');
    expect(dialog.background.base).toBe(themeModelFor(DEFAULT_THEME_ID).background.raised.base);
    expect(footer.text.faint).not.toBe(dialog.text.faint);
    const primary = themeModelFor(DEFAULT_THEME_ID).background.action.primary;
    expect(primary.state({ focused: true })).toBe(primary.focused);
    expect(primary.state({})).toBe(primary.base);
  });

  it('keeps mode colors distinct from the interactive accent', () => {
    for (const entry of BUILTINS) {
      const theme = entry.model;
      expect(policyColor(theme, 'plan')).not.toBe(theme.hue.accent[200]);
      expect(policyColor(theme, 'build')).not.toBe(theme.hue.accent[200]);
      expect(theme.hue.plan).toBeDefined();
      expect(theme.hue.build).toBeDefined();
      expect(policyColor(theme, 'plan')).not.toBe(policyColor(theme, 'build'));
    }
  });

  it('computes WCAG-style contrast ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
  });
});
