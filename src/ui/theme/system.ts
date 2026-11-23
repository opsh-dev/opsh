import { createHueScale, edgeColor, lighten, mix, modeForBackground, neutralScale, rgbToHex } from './color.js';
import type { ThemeDocument } from './types.js';

export interface TerminalPalette {
  palette: Array<string | null>;
  defaultForeground: string | null;
  defaultBackground: string | null;
}

const BLACK = rgbToHex({ r: 0, g: 0, b: 0 });
const WHITE = rgbToHex({ r: 255, g: 255, b: 255 });

/** Generate a v2 theme document from the terminal's reported palette. */
export function generateSystemDocument(colors: TerminalPalette): ThemeDocument {
  const background = colors.defaultBackground ?? colors.palette[0] ?? BLACK;
  const foreground = colors.defaultForeground ?? colors.palette[7] ?? WHITE;
  const mode = modeForBackground(background);
  const accent = colors.palette[6] ?? colors.palette[4] ?? foreground;
  const interactive = colors.palette[4] ?? accent;
  const secondary = colors.palette[5] ?? accent;
  const info = colors.palette[6] ?? interactive;
  const success = colors.palette[2] ?? info;
  const warning = colors.palette[3] ?? accent;
  const error = colors.palette[1] ?? warning;

  const neutral = neutralScale({
    foreground,
    secondary: mix(foreground, background, 0.22),
    muted: mix(foreground, background, 0.42),
    disabled: mix(foreground, background, 0.58),
    border: mix(foreground, background, 0.68),
    borderSubtle: mix(foreground, background, 0.8),
    raised: mix(background, foreground, 0.08),
    base: background,
    edge: edgeColor(background, mode),
  });

  return {
    name: 'system',
    description: 'generated from the terminal palette',
    base: {
      categorical: ['accent', 'secondary', 'info', 'success', 'warning', 'error'],
      text: {
        base: '$hue.neutral.100',
        muted: '$hue.neutral.200',
        faint: '$hue.neutral.300',
        action: {
          primary: {
            base: '$text.base',
            $disabled: '$hue.neutral.400',
            $focused: '$hue.neutral.900',
            $selected: '$hue.interactive.200',
          },
          secondary: { base: '$text.muted', $hovered: '$text.base' },
          destructive: { base: '$hue.neutral.900', $disabled: '$hue.neutral.400' },
        },
        formfield: {
          base: '$text.base',
          $hovered: '$hue.interactive.200',
          $focused: '$hue.interactive.200',
          $pressed: '$hue.interactive.200',
          $selected: '$hue.interactive.200',
          $disabled: '$hue.neutral.400',
        },
        feedback: {
          error: { base: '$hue.error.200' },
          warning: { base: '$hue.warning.200' },
          success: { base: '$hue.success.200' },
          info: { base: '$hue.info.200' },
        },
      },
      background: {
        base: '$hue.neutral.800',
        raised: { base: '$hue.neutral.700', high: '$hue.neutral.600', max: '$hue.neutral.500' },
        action: {
          primary: {
            base: 'transparent',
            $hovered: '$hue.neutral.700',
            $focused: '$hue.interactive.200',
            $selected: 'transparent',
          },
          secondary: { base: 'transparent' },
          destructive: { base: '$hue.error.200' },
        },
        formfield: { base: '$background.base' },
        feedback: {
          error: { base: '$background.base' },
          warning: { base: '$background.base' },
          success: { base: '$background.base' },
          info: { base: '$background.base' },
        },
      },
      border: { base: '$hue.neutral.500' },
      scrollbar: { base: '$hue.neutral.400' },
      diff: {
        text: {
          added: '$hue.success.200',
          removed: '$hue.error.200',
          context: '$hue.neutral.200',
          hunkHeader: '$hue.neutral.300',
        },
        background: {
          added: mix(background, success, 0.2),
          removed: mix(background, error, 0.2),
          context: '$hue.neutral.700',
        },
        highlight: { added: lighten(success, 0.2), removed: lighten(error, 0.2) },
        lineNumber: {
          text: '$hue.neutral.300',
          background: {
            added: mix(background, success, 0.1),
            removed: mix(background, error, 0.1),
          },
        },
      },
      syntax: {
        comment: '$hue.neutral.300',
        keyword: '$hue.secondary.200',
        function: '$hue.info.200',
        variable: '$hue.error.200',
        string: '$hue.success.200',
        number: '$hue.warning.200',
        type: '$hue.warning.300',
        operator: '$hue.info.300',
        punctuation: '$hue.neutral.100',
      },
      markdown: {
        text: '$hue.neutral.100',
        heading: '$hue.accent.200',
        link: '$hue.info.200',
        linkText: '$hue.info.300',
        code: '$hue.success.200',
        blockQuote: '$hue.warning.300',
        emphasis: '$hue.warning.200',
        strong: '$hue.warning.200',
        horizontalRule: '$hue.neutral.300',
        listItem: '$hue.accent.200',
        listEnumeration: '$hue.info.200',
        image: '$hue.accent.200',
        imageText: '$hue.info.200',
        codeBlock: '$hue.neutral.100',
      },
      '@dialog': {
        background: {
          base: '$background.raised.base',
          action: { primary: { $hovered: '$background.raised.high' } },
        },
        '@footer': { text: { muted: '$hue.neutral.200' } },
      },
    },
    [mode]: {
      hue: {
        neutral,
        accent: createHueScale(accent, mode),
        interactive: createHueScale(interactive, mode),
        secondary: createHueScale(secondary, mode),
        info: createHueScale(info, mode),
        success: createHueScale(success, mode),
        warning: createHueScale(warning, mode),
        running: createHueScale(warning, mode),
        error: createHueScale(error, mode),
      },
    },
  };
}
