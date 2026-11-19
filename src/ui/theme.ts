/**
 * UI palette definitions. `ThemeProvider` supplies the active palette through
 * React context; helpers that need semantic colors take the palette as an
 * argument. The default follows opencode's dark theme.
 *
 * OpenTUI degrades these hex values on terminals without truecolor support.
 */
export interface ThemePalette {
  background: string;
  panel: string;
  text: string;
  muted: string;
  faint: string;
  border: string;
  accent: string;
  /** Plan mode indicator. Kept distinct from the interactive accent. */
  plan: string;
  /** Build mode indicator. Kept distinct from the interactive accent. */
  build: string;
  info: string;
  purple: string;
  success: string;
  warning: string;
  error: string;
  yellow: string;
}

export interface ThemeOption {
  id: ThemeId;
  label: string;
  description: string;
  palette: ThemePalette;
}

export type ThemeId = 'opsh' | 'midnight' | 'nord' | 'gruvbox' | 'light';

export const DEFAULT_THEME_ID: ThemeId = 'opsh';

export const THEMES: readonly ThemeOption[] = [
  {
    id: 'opsh',
    label: 'opsh',
    description: 'warm dark, the default',
    palette: {
      background: '#0a0a0a',
      panel: '#181818',
      text: '#eeeeee',
      muted: '#808080',
      faint: '#606060',
      border: '#3c3c3c',
      accent: '#fab283',
      plan: '#9d7cd8',
      build: '#5c9cf5',
      info: '#5c9cf5',
      purple: '#9d7cd8',
      success: '#7fd88f',
      warning: '#f5a742',
      error: '#e06c75',
      yellow: '#e5c07b',
    },
  },
  {
    id: 'midnight',
    label: 'midnight',
    description: 'deep blue with cool highlights',
    palette: {
      background: '#0b1020',
      panel: '#151d33',
      text: '#dbe4ff',
      muted: '#8a96b8',
      faint: '#5b6685',
      border: '#2c3a5c',
      accent: '#7aa2f7',
      plan: '#bb9af7',
      build: '#7dcfff',
      info: '#7dcfff',
      purple: '#bb9af7',
      success: '#9ece6a',
      warning: '#e0af68',
      error: '#f7768e',
      yellow: '#e0af68',
    },
  },
  {
    id: 'nord',
    label: 'nord',
    description: 'arctic blue-gray, low contrast',
    palette: {
      background: '#2e3440',
      panel: '#3b4252',
      text: '#eceff4',
      muted: '#a3aec2',
      faint: '#7b869a',
      border: '#4c566a',
      accent: '#88c0d0',
      plan: '#b48ead',
      build: '#5e81ac',
      info: '#81a1c1',
      purple: '#b48ead',
      success: '#a3be8c',
      warning: '#ebcb8b',
      error: '#bf616a',
      yellow: '#ebcb8b',
    },
  },
  {
    id: 'gruvbox',
    label: 'gruvbox',
    description: 'warm retro with a golden accent',
    palette: {
      background: '#1d2021',
      panel: '#282828',
      text: '#ebdbb2',
      muted: '#a89984',
      faint: '#7c6f64',
      border: '#3c3836',
      accent: '#fabd2f',
      plan: '#d3869b',
      build: '#83a598',
      info: '#83a598',
      purple: '#d3869b',
      success: '#b8bb26',
      warning: '#fe8019',
      error: '#fb4934',
      yellow: '#fabd2f',
    },
  },
  {
    id: 'light',
    label: 'light',
    description: 'paper background for bright rooms',
    palette: {
      background: '#fafafa',
      panel: '#f0f0f0',
      text: '#1f2328',
      muted: '#57606a',
      faint: '#8c959f',
      border: '#d0d7de',
      accent: '#0969da',
      plan: '#8250df',
      build: '#0f766e',
      info: '#0969da',
      purple: '#8250df',
      success: '#1a7f37',
      warning: '#bc4c00',
      error: '#cf222e',
      yellow: '#9a6700',
    },
  },
];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && THEMES.some((entry) => entry.id === value);
}

export function themeFor(id: ThemeId): ThemePalette {
  return (THEMES.find((entry) => entry.id === id) ?? THEMES[0]!).palette;
}

/** Mode colors. Each theme picks a categorical pair, not a warning color. */
export function policyColor(theme: ThemePalette, mode: string): string {
  if (mode === 'plan') return theme.plan;
  if (mode === 'build') return theme.build;
  return theme.text;
}

/** Risk badge colors used by tool lines and approvals. */
export function riskColor(theme: ThemePalette, risk: string | undefined): string {
  if (risk === 'destructive') return theme.error;
  if (risk === 'modifying') return theme.warning;
  return theme.muted;
}
