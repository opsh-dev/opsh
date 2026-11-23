/**
 * Theme facade. The full v2 engine lives under `src/ui/theme/`; every panel
 * consumes `ResolvedTheme` from `useTheme()`.
 */
import type { ResolvedTheme } from './theme/index.js';

export {
  DEFAULT_THEME_ID,
  assertResolvedTheme,
  contrastRatio,
  createHueScale,
  darken,
  generateSyntax,
  generateSystemDocument,
  hasTheme,
  isThemeId,
  lighten,
  loadCustomThemes,
  mix,
  modeForBackground,
  neutralScale,
  parseHex,
  parseThemeDocument,
  relativeLuminance,
  resolveTheme,
  resolveThemeDocument,
  rgbToHex,
  selectTheme,
  selectThemeMode,
  setCustomThemes,
  setSystemThemeFromPalette,
  subscribeThemes,
  supportsThemeMode,
  themeDirectories,
  themeDocumentFor,
  themeEntryFor,
  themeModeFor,
  themeModelFor,
  themeModes,
  themeRevision,
  themes,
  type CustomThemeResult,
  type HueScale,
  type Mode,
  type ResolvedTheme,
  type ResolvedThemeTokens,
  type SurfaceName,
  type TerminalPalette,
  type ThemeDefinition,
  type ThemeDocument,
  type ThemeEntry,
  type ThemeLoadOptions,
  type ThemeMeta,
  type ThemeSource,
} from './theme/index.js';
export type { SyntaxStyleDefinition } from './theme/index.js';


/** Native OpenTUI controls accept this as an explicit no-paint surface. */
export const TRANSPARENT = 'transparent';

/** Mode colors. Plan/build are a categorical axis, never a warning color. */
export function policyColor(theme: ResolvedTheme, mode: string): string {
  if (mode === 'plan') {
    return theme.hue.plan?.[200] ?? theme.categorical[1]?.[200] ?? theme.hue.accent[200];
  }
  if (mode === 'build') {
    return theme.hue.build?.[200] ?? theme.hue.info?.[200] ?? theme.text.feedback.info.base;
  }
  return theme.text.base;
}

/** Risk badge colors used by tool lines and approvals. */
export function riskColor(theme: ResolvedTheme, risk: string | undefined): string {
  if (risk === 'destructive') return theme.text.feedback.error.base;
  if (risk === 'modifying' || risk === 'modify') return theme.text.feedback.warning.base;
  if (risk === 'read-only' || risk === 'safe') return theme.text.feedback.info.base;
  return theme.text.muted;
}

/** Active/streaming color, distinct from an approval warning. */
export function runningColor(theme: ResolvedTheme): string {
  return theme.hue.running?.[200] ?? theme.text.feedback.warning.base;
}

/** Severity colors for notices, reports, toasts, and command results. */
export function toneColor(theme: ResolvedTheme, tone: string | undefined): string {
  if (tone === 'error') return theme.text.feedback.error.base;
  if (tone === 'warn' || tone === 'warning') return theme.text.feedback.warning.base;
  if (tone === 'success') return theme.text.feedback.success.base;
  return theme.text.feedback.info.base;
}

/**
 * Semantic overlay tones. The border of every menu, picker, and dialog says
 * what the overlay is about:
 *
 * - `neutral`: navigation and pickers.
 * - `accent`: operator-owned editing (host and group forms, plans).
 * - `info`: read-only approvals and questions.
 * - `warning`: modifying approvals and credential prompts.
 * - `danger`: destructive approvals and irreversible confirmations.
 */
export type OverlayTone = 'neutral' | 'accent' | 'info' | 'warning' | 'danger';

export function overlayToneColor(theme: ResolvedTheme, tone: OverlayTone): string {
  if (tone === 'accent') return theme.hue.accent[200];
  if (tone === 'info') return theme.text.feedback.info.base;
  if (tone === 'warning') return theme.text.feedback.warning.base;
  if (tone === 'danger') return theme.text.feedback.error.base;
  return theme.border.base;
}

/** Overlay tone for a command risk level; unknown risk is never shown as safe. */
export function riskTone(risk: string | undefined): OverlayTone {
  if (risk === 'destructive') return 'danger';
  if (risk === 'read-only' || risk === 'safe') return 'info';
  return 'warning';
}
