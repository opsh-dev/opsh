/**
 * The single source of truth for every color used by the TUI.
 *
 * Themes are strict, typed token sets. Components must read semantic tokens
 * from `useTheme()` rather than raw color strings. OpenTUI degrades these hex
 * values on terminals without truecolor support.
 */
export interface ThemeTokens {
  /** Surfaces, from the application floor to raised inputs and code blocks. */
  bg: {
    base: string;
    elevated: string;
    selected: string;
    /** Reserved for filled input surfaces and native controls. */
    input: string;
    /** Reserved for code/diff content surfaces where the renderable supports it. */
    code: string;
  };
  text: {
    primary: string;
    secondary: string;
    muted: string;
    /** Text drawn on top of `accent.primary` or `bg.selected`. */
    inverse: string;
  };
  border: {
    default: string;
    focused: string;
    subtle: string;
  };
  accent: {
    primary: string;
    /** Reserved for nested emphasis that should not compete with primary actions. */
    secondary: string;
  };
  state: {
    /** Reserved for explicit focus rings; borders use `border.focused`. */
    focus: string;
    /** Reserved for hover-only surfaces where the cursor is not the highlight. */
    hover: string;
    disabled: string;
  };
  status: {
    success: string;
    running: string;
    warning: string;
    error: string;
    info: string;
  };
  /** Operational risk semantics used by tool lines and approval dialogs. */
  risk: {
    safe: string;
    modify: string;
    destructive: string;
  };
  /** Target marker and per-host output differentiation. */
  host: {
    tag: string;
    output: string;
    outputAlt: string;
  };
  /** Optional, subdued model-reasoning blocks. */
  reasoning: {
    text: string;
    border: string;
  };
  /** Plan/build are a categorical axis, never a warning color. */
  mode: {
    plan: string;
    build: string;
  };
  diff: {
    addedBg: string;
    removedBg: string;
    contextBg: string;
    addedSign: string;
    removedSign: string;
    lineNumberBg: string;
  };
  /** Markdown/code tokens consumed by SyntaxStyle. */
  syntax: {
    keyword: string;
    string: string;
    number: string;
    comment: string;
    heading: string;
    link: string;
    raw: string;
    quote: string;
  };
}

export interface ThemeDefinition {
  id: ThemeId;
  label: string;
  description: string;
  tokens: ThemeTokens;
}

export type ThemeId = 'opsh' | 'midnight' | 'nord' | 'gruvbox' | 'light' | 'minimal';

export const DEFAULT_THEME_ID: ThemeId = 'opsh';

/** Native OpenTUI controls accept this as an explicit no-paint surface. */
export const TRANSPARENT = 'transparent';

function tokens(value: ThemeTokens): ThemeTokens {
  return value;
}

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: 'opsh',
    label: 'opsh',
    description: 'warm dark, the default',
    tokens: tokens({
      bg: {
        base: '#0a0a0a',
        elevated: '#181818',
        selected: '#2a2a2a',
        input: '#101010',
        code: '#141414',
      },
      text: {
        primary: '#eeeeee',
        secondary: '#b8b8b8',
        muted: '#929292',
        inverse: '#0a0a0a',
      },
      border: {
        default: '#3c3c3c',
        focused: '#fab283',
        subtle: '#2a2a2a',
      },
      accent: {
        primary: '#fab283',
        secondary: '#9d7cd8',
      },
      state: {
        focus: '#fab283',
        hover: '#ffc9a3',
        disabled: '#707070',
      },
      status: {
        success: '#7fd88f',
        running: '#f5a742',
        warning: '#f5a742',
        error: '#e06c75',
        info: '#5c9cf5',
      },
      risk: {
        safe: '#5c9cf5',
        modify: '#f5a742',
        destructive: '#e06c75',
      },
      host: {
        tag: '#fab283',
        output: '#141414',
        outputAlt: '#181818',
      },
      reasoning: {
        text: '#a9a0c0',
        border: '#6b5a8c',
      },
      mode: {
        plan: '#9d7cd8',
        build: '#5c9cf5',
      },
      diff: {
        addedBg: '#102318',
        removedBg: '#2a1215',
        contextBg: '#141414',
        addedSign: '#7fd88f',
        removedSign: '#e06c75',
        lineNumberBg: '#101010',
      },
      syntax: {
        keyword: '#9d7cd8',
        string: '#7fd88f',
        number: '#f5a742',
        comment: '#929292',
        heading: '#fab283',
        link: '#5c9cf5',
        raw: '#e5c07b',
        quote: '#a9a0c0',
      },
    }),
  },
  {
    id: 'midnight',
    label: 'midnight',
    description: 'deep blue with cool highlights',
    tokens: tokens({
      bg: {
        base: '#0b1020',
        elevated: '#151d33',
        selected: '#223055',
        input: '#0d1428',
        code: '#101a30',
      },
      text: {
        primary: '#dbe4ff',
        secondary: '#b6c2e4',
        muted: '#9aa6c8',
        inverse: '#0b1020',
      },
      border: {
        default: '#2c3a5c',
        focused: '#7aa2f7',
        subtle: '#1f2a45',
      },
      accent: {
        primary: '#7aa2f7',
        secondary: '#bb9af7',
      },
      state: {
        focus: '#7aa2f7',
        hover: '#9ab8ff',
        disabled: '#5b6685',
      },
      status: {
        success: '#9ece6a',
        running: '#e0af68',
        warning: '#e0af68',
        error: '#f7768e',
        info: '#7dcfff',
      },
      risk: {
        safe: '#7dcfff',
        modify: '#e0af68',
        destructive: '#f7768e',
      },
      host: {
        tag: '#7aa2f7',
        output: '#101a30',
        outputAlt: '#151d33',
      },
      reasoning: {
        text: '#b3c0e8',
        border: '#5a6a9a',
      },
      mode: {
        plan: '#bb9af7',
        build: '#7dcfff',
      },
      diff: {
        addedBg: '#10291c',
        removedBg: '#33131b',
        contextBg: '#101a30',
        addedSign: '#9ece6a',
        removedSign: '#f7768e',
        lineNumberBg: '#0d1428',
      },
      syntax: {
        keyword: '#bb9af7',
        string: '#9ece6a',
        number: '#e0af68',
        comment: '#9aa6c8',
        heading: '#7aa2f7',
        link: '#7dcfff',
        raw: '#e0af68',
        quote: '#b3c0e8',
      },
    }),
  },
  {
    id: 'nord',
    label: 'nord',
    description: 'arctic blue-gray, balanced contrast',
    tokens: tokens({
      bg: {
        base: '#2e3440',
        elevated: '#3b4252',
        selected: '#434c5e',
        input: '#343b49',
        code: '#353c4a',
      },
      text: {
        primary: '#eceff4',
        secondary: '#d8dee9',
        muted: '#b8c2d4',
        inverse: '#2e3440',
      },
      border: {
        default: '#4c566a',
        focused: '#88c0d0',
        subtle: '#434c5e',
      },
      accent: {
        primary: '#88c0d0',
        secondary: '#b48ead',
      },
      state: {
        focus: '#88c0d0',
        hover: '#9fd3e0',
        disabled: '#7b869a',
      },
      status: {
        success: '#a3be8c',
        running: '#ebcb8b',
        warning: '#ebcb8b',
        error: '#f5a3ab',
        info: '#9bb8d6',
      },
      risk: {
        safe: '#9bb8d6',
        modify: '#ebcb8b',
        destructive: '#f5a3ab',
      },
      host: {
        tag: '#88c0d0',
        output: '#353c4a',
        outputAlt: '#3b4252',
      },
      reasoning: {
        text: '#d3c4e0',
        border: '#7d6b91',
      },
      mode: {
        plan: '#d0a0c8',
        build: '#8fb8e0',
      },
      diff: {
        addedBg: '#33402f',
        removedBg: '#452b31',
        contextBg: '#353c4a',
        addedSign: '#a3be8c',
        removedSign: '#f5a3ab',
        lineNumberBg: '#343b49',
      },
      syntax: {
        keyword: '#d0a0c8',
        string: '#a3be8c',
        number: '#ebcb8b',
        comment: '#b8c2d4',
        heading: '#88c0d0',
        link: '#9bb8d6',
        raw: '#ebcb8b',
        quote: '#d3c4e0',
      },
    }),
  },
  {
    id: 'gruvbox',
    label: 'gruvbox',
    description: 'warm retro with a golden accent',
    tokens: tokens({
      bg: {
        base: '#1d2021',
        elevated: '#282828',
        selected: '#3c3836',
        input: '#202324',
        code: '#242626',
      },
      text: {
        primary: '#ebdbb2',
        secondary: '#d5c4a1',
        muted: '#b8a58e',
        inverse: '#1d2021',
      },
      border: {
        default: '#504945',
        focused: '#fabd2f',
        subtle: '#3c3836',
      },
      accent: {
        primary: '#fabd2f',
        secondary: '#d3869b',
      },
      state: {
        focus: '#fabd2f',
        hover: '#ffd75f',
        disabled: '#7c6f64',
      },
      status: {
        success: '#b8bb26',
        running: '#fe8019',
        warning: '#fe8019',
        error: '#ff6b5a',
        info: '#83a598',
      },
      risk: {
        safe: '#83a598',
        modify: '#fe8019',
        destructive: '#ff6b5a',
      },
      host: {
        tag: '#fabd2f',
        output: '#242626',
        outputAlt: '#282828',
      },
      reasoning: {
        text: '#d5b8c8',
        border: '#8f6b80',
      },
      mode: {
        plan: '#d3869b',
        build: '#83a598',
      },
      diff: {
        addedBg: '#2b331c',
        removedBg: '#3d1f1f',
        contextBg: '#242626',
        addedSign: '#b8bb26',
        removedSign: '#ff6b5a',
        lineNumberBg: '#202324',
      },
      syntax: {
        keyword: '#d3869b',
        string: '#b8bb26',
        number: '#fe8019',
        comment: '#b8a58e',
        heading: '#fabd2f',
        link: '#83a598',
        raw: '#fabd2f',
        quote: '#d5b8c8',
      },
    }),
  },
  {
    id: 'light',
    label: 'light',
    description: 'paper background for bright rooms',
    tokens: tokens({
      bg: {
        base: '#fafafa',
        elevated: '#f0f0f0',
        selected: '#d7e6f7',
        input: '#ffffff',
        code: '#f3f3f3',
      },
      text: {
        primary: '#1f2328',
        secondary: '#424a53',
        muted: '#57606a',
        inverse: '#ffffff',
      },
      border: {
        default: '#d0d7de',
        focused: '#0969da',
        subtle: '#e4e8ec',
      },
      accent: {
        primary: '#0969da',
        secondary: '#8250df',
      },
      state: {
        focus: '#0969da',
        hover: '#218bff',
        disabled: '#8c959f',
      },
      status: {
        success: '#177a33',
        running: '#8a5a00',
        warning: '#a63f00',
        error: '#cf222e',
        info: '#0969da',
      },
      risk: {
        safe: '#0969da',
        modify: '#a63f00',
        destructive: '#cf222e',
      },
      host: {
        tag: '#0969da',
        output: '#f6f8fa',
        outputAlt: '#f0f0f0',
      },
      reasoning: {
        text: '#57606a',
        border: '#b6c2cf',
      },
      mode: {
        plan: '#6f3fd0',
        build: '#0f766e',
      },
      diff: {
        addedBg: '#e6ffec',
        removedBg: '#ffebe9',
        contextBg: '#f6f8fa',
        addedSign: '#177a33',
        removedSign: '#cf222e',
        lineNumberBg: '#f3f3f3',
      },
      syntax: {
        keyword: '#8250df',
        string: '#177a33',
        number: '#a63f00',
        comment: '#57606a',
        heading: '#0969da',
        link: '#0969da',
        raw: '#9a6700',
        quote: '#57606a',
      },
    }),
  },
  {
    id: 'minimal',
    label: 'minimal',
    description: 'ANSI-friendly, minimal color',
    tokens: tokens({
      bg: {
        base: '#000000',
        elevated: '#1a1a1a',
        selected: '#333333',
        input: '#000000',
        code: '#111111',
      },
      text: {
        primary: '#ffffff',
        secondary: '#c0c0c0',
        muted: '#a0a0a0',
        inverse: '#000000',
      },
      border: {
        default: '#444444',
        focused: '#00afff',
        subtle: '#222222',
      },
      accent: {
        primary: '#00afff',
        secondary: '#d787ff',
      },
      state: {
        focus: '#00afff',
        hover: '#5fafff',
        disabled: '#585858',
      },
      status: {
        success: '#00af00',
        running: '#d7af00',
        warning: '#d7af00',
        error: '#ff6b6b',
        info: '#00afff',
      },
      risk: {
        safe: '#00afff',
        modify: '#d7af00',
        destructive: '#ff6b6b',
      },
      host: {
        tag: '#00afff',
        output: '#111111',
        outputAlt: '#1a1a1a',
      },
      reasoning: {
        text: '#a8a8a8',
        border: '#585858',
      },
      mode: {
        plan: '#d787ff',
        build: '#5fafff',
      },
      diff: {
        addedBg: '#002b00',
        removedBg: '#3a0000',
        contextBg: '#111111',
        addedSign: '#00af00',
        removedSign: '#ff6b6b',
        lineNumberBg: '#111111',
      },
      syntax: {
        keyword: '#d787ff',
        string: '#00af00',
        number: '#d7af00',
        comment: '#a0a0a0',
        heading: '#00afff',
        link: '#5fafff',
        raw: '#00af00',
        quote: '#a8a8a8',
      },
    }),
  },
];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && THEMES.some((entry) => entry.id === value);
}

export function themeFor(id: ThemeId): ThemeTokens {
  return (THEMES.find((entry) => entry.id === id) ?? THEMES[0]!).tokens;
}

/** Mode colors. Each theme picks a categorical pair, not a warning color. */
export function policyColor(theme: ThemeTokens, mode: string): string {
  if (mode === 'plan') return theme.mode.plan;
  if (mode === 'build') return theme.mode.build;
  return theme.text.primary;
}

/** Risk badge colors used by tool lines and approvals. */
export function riskColor(theme: ThemeTokens, risk: string | undefined): string {
  if (risk === 'destructive') return theme.risk.destructive;
  if (risk === 'modifying' || risk === 'modify') return theme.risk.modify;
  if (risk === 'read-only' || risk === 'safe') return theme.risk.safe;
  return theme.text.muted;
}

/** Severity colors for notices, reports, toasts, and command results. */
export function toneColor(theme: ThemeTokens, tone: string | undefined): string {
  if (tone === 'error') return theme.status.error;
  if (tone === 'warn' || tone === 'warning') return theme.status.warning;
  if (tone === 'success') return theme.status.success;
  return theme.status.info;
}

/** Markdown/code syntax map. Kept next to the tokens so no panel owns a palette. */
export interface SyntaxStyleDefinition {
  fg?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export function syntaxStyles(
  theme: ThemeTokens,
  variant: 'transcript' | 'final' = 'transcript',
): Record<string, SyntaxStyleDefinition> {
  const heading = variant === 'final' ? theme.status.info : theme.accent.primary;
  const bold = variant === 'final' ? theme.accent.primary : undefined;
  const italic = variant === 'final' ? theme.text.secondary : undefined;
  return {
    default: { fg: theme.text.primary },
    keyword: { fg: theme.syntax.keyword, bold: true },
    string: { fg: theme.syntax.string },
    number: { fg: theme.syntax.number },
    comment: { fg: theme.syntax.comment, italic: true },
    'markup.heading': { fg: heading, bold: true },
    ...(bold ? { 'markup.bold': { fg: bold, bold: true } } : { 'markup.bold': { bold: true } }),
    ...(italic
      ? { 'markup.italic': { fg: italic, italic: true } }
      : { 'markup.italic': { italic: true } }),
    'markup.link': { fg: theme.syntax.link, underline: true },
    'markup.raw': { fg: variant === 'final' ? theme.syntax.string : theme.syntax.raw },
    ...(variant === 'final'
      ? { 'markup.quote': { fg: theme.syntax.quote, italic: true } }
      : {}),
  };
}

/** WCAG-style relative luminance for a `#rrggbb` color. */
export function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return 0;
  const value = match[1]!;
  const channels = [0, 2, 4].map((offset) => {
    const channel = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/** Contrast ratio between two `#rrggbb` colors, from 1 to 21. */
export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}
