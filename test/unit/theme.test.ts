import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_ID,
  contrastRatio,
  isThemeId,
  policyColor,
  riskColor,
  syntaxStyles,
  THEMES,
  themeFor,
  toneColor,
  type ThemeTokens,
} from '../../src/ui/theme.js';

function flattenColors(
  value: unknown,
  prefix = '',
): Array<{ path: string; value: string }> {
  if (typeof value === 'string') return [{ path: prefix, value }];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) =>
    flattenColors(child, prefix ? `${prefix}.${key}` : key),
  );
}

const EXPECTED_PATHS = flattenColors(THEMES[0]!.tokens)
  .map((entry) => entry.path)
  .sort();

function tokenValues(tokens: ThemeTokens): string[] {
  return flattenColors(tokens).map((entry) => entry.value);
}

describe('color themes', () => {
  it('offers complete palettes with unique ids and one shape', () => {
    expect(THEMES.length).toBeGreaterThanOrEqual(5);
    expect(THEMES.length).toBeLessThanOrEqual(8);
    expect(new Set(THEMES.map((entry) => entry.id)).size).toBe(THEMES.length);
    for (const entry of THEMES) {
      expect(entry.label.trim()).not.toBe('');
      expect(entry.description.trim()).not.toBe('');
      expect(
        flattenColors(entry.tokens)
          .map((token) => token.path)
          .sort(),
      ).toEqual(EXPECTED_PATHS);
      for (const color of tokenValues(entry.tokens)) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it('includes the default dark, light, and minimal themes', () => {
    expect(isThemeId(DEFAULT_THEME_ID)).toBe(true);
    expect(isThemeId('light')).toBe(true);
    expect(isThemeId('minimal')).toBe(true);
    for (const entry of THEMES) expect(isThemeId(entry.id)).toBe(true);
    expect(isThemeId('unknown')).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
  });

  it('resolves immutable token sets by id', () => {
    const light = themeFor('light');
    expect(light.bg.base).toBe('#fafafa');
    expect(themeFor('light')).toBe(light);
    expect(themeFor(DEFAULT_THEME_ID).accent.primary).not.toBe(light.accent.primary);
  });

  it('keeps text and operational colors readable', () => {
    for (const entry of THEMES) {
      const theme = entry.tokens;
      expect(contrastRatio(theme.text.primary, theme.bg.base)).toBeGreaterThanOrEqual(7);
      expect(
        contrastRatio(theme.text.secondary, theme.bg.elevated),
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme.text.muted, theme.bg.elevated)).toBeGreaterThanOrEqual(4.5);
      for (const color of [
        theme.status.success,
        theme.status.running,
        theme.status.warning,
        theme.status.error,
        theme.status.info,
        theme.risk.safe,
        theme.risk.modify,
        theme.risk.destructive,
        theme.mode.plan,
        theme.mode.build,
        theme.accent.primary,
      ]) {
        expect(contrastRatio(color, theme.bg.elevated)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('derives policy, risk, tone, and syntax colors from the supplied tokens', () => {
    const light = themeFor('light');
    expect(policyColor(light, 'plan')).toBe(light.mode.plan);
    expect(policyColor(light, 'build')).toBe(light.mode.build);
    expect(riskColor(light, 'destructive')).toBe(light.risk.destructive);
    expect(riskColor(light, 'modifying')).toBe(light.risk.modify);
    expect(riskColor(light, 'read-only')).toBe(light.risk.safe);
    expect(riskColor(light, undefined)).toBe(light.text.muted);
    expect(toneColor(light, 'error')).toBe(light.status.error);
    expect(toneColor(light, 'warn')).toBe(light.status.warning);
    expect(toneColor(light, 'success')).toBe(light.status.success);
    expect(toneColor(light, 'info')).toBe(light.status.info);
    expect(syntaxStyles(light).default).toEqual({ fg: light.text.primary });
    expect(syntaxStyles(light, 'final')['markup.heading']).toEqual({
      fg: light.status.info,
      bold: true,
    });
  });

  it('keeps mode colors distinct from the interactive accent', () => {
    for (const entry of THEMES) {
      expect(entry.tokens.mode.plan).not.toBe(entry.tokens.accent.primary);
      expect(entry.tokens.mode.build).not.toBe(entry.tokens.accent.primary);
      expect(entry.tokens.mode.plan).not.toBe(entry.tokens.mode.build);
    }
  });

  it('computes WCAG-style contrast ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
  });
});
