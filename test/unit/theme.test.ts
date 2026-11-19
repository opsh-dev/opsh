import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_ID,
  isThemeId,
  policyColor,
  riskColor,
  THEMES,
  themeFor,
} from '../../src/ui/theme.js';

describe('color themes', () => {
  it('offers a small set of complete palettes with unique ids', () => {
    expect(THEMES.length).toBeGreaterThanOrEqual(4);
    expect(THEMES.length).toBeLessThanOrEqual(5);
    expect(new Set(THEMES.map((entry) => entry.id)).size).toBe(THEMES.length);
    for (const entry of THEMES) {
      expect(entry.label.trim()).not.toBe('');
      expect(entry.description.trim()).not.toBe('');
      for (const color of Object.values(entry.palette)) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it('validates theme ids', () => {
    expect(isThemeId(DEFAULT_THEME_ID)).toBe(true);
    for (const entry of THEMES) expect(isThemeId(entry.id)).toBe(true);
    expect(isThemeId('unknown')).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
  });

  it('resolves immutable palettes by id', () => {
    const light = themeFor('light');
    expect(light.background).toBe('#fafafa');
    expect(themeFor('light')).toBe(light);
    expect(themeFor(DEFAULT_THEME_ID).accent).not.toBe(light.accent);
  });

  it('derives policy and risk colors from the supplied palette', () => {
    const light = themeFor('light');
    expect(policyColor(light, 'plan')).toBe(light.plan);
    expect(policyColor(light, 'build')).toBe(light.build);
    expect(riskColor(light, 'destructive')).toBe(light.error);
    expect(riskColor(light, 'modifying')).toBe(light.warning);
    expect(riskColor(light, undefined)).toBe(light.muted);
  });

  it('keeps mode colors distinct from the interactive accent', () => {
    for (const entry of THEMES) {
      expect(entry.palette.plan).not.toBe(entry.palette.accent);
      expect(entry.palette.build).not.toBe(entry.palette.accent);
      expect(entry.palette.plan).not.toBe(entry.palette.build);
    }
  });
});
