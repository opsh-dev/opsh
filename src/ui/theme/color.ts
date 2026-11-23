import { HUE_STEPS, type HueScale, type Mode } from './types.js';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function isHexColor(value: string): boolean {
  return /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value);
}

export function parseHex(value: string): Rgb | undefined {
  if (!isHexColor(value)) return undefined;
  let hex = value.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    hex = hex
      .slice(0, 3)
      .split('')
      .map((char) => `${char}${char}`)
      .join('');
  } else if (hex.length === 8) {
    hex = hex.slice(0, 6);
  }
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

export function rgbToHex(rgb: Rgb): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

/** Mix `amount` (0..1) of `to` into `from`. */
export function mix(from: string, to: string, amount: number): string {
  const left = parseHex(from);
  const right = parseHex(to);
  if (!left || !right) return from;
  const ratio = Math.max(0, Math.min(1, amount));
  return rgbToHex({
    r: left.r + (right.r - left.r) * ratio,
    g: left.g + (right.g - left.g) * ratio,
    b: left.b + (right.b - left.b) * ratio,
  });
}

function mixTarget(from: string, target: Rgb, amount: number): string {
  const color = parseHex(from);
  if (!color) return from;
  const ratio = Math.max(0, Math.min(1, amount));
  return rgbToHex({
    r: color.r + (target.r - color.r) * ratio,
    g: color.g + (target.g - color.g) * ratio,
    b: color.b + (target.b - color.b) * ratio,
  });
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };

export function lighten(color: string, amount: number): string {
  return mixTarget(color, WHITE, amount);
}

export function darken(color: string, amount: number): string {
  return mixTarget(color, BLACK, amount);
}

/** Build the nine-step scale used by the v2 theme model. */
export function createHueScale(color: string, mode: Mode): HueScale {
  const amounts = [0.45, 0, 0.14, 0.26, 0.38, 0.5, 0.62, 0.74, 0.86];
  return Object.fromEntries(
    HUE_STEPS.map((step, index) => {
      const amount = amounts[index]!;
      if (amount === 0) return [step, color];
      if (mode === 'dark') {
        return [step, index < 1 ? lighten(color, amount * 0.65) : darken(color, amount * 0.65)];
      }
      return [step, index < 1 ? darken(color, amount * 0.65) : lighten(color, amount * 0.65)];
    }),
  ) as HueScale;
}

/** A neutral scale made from exact semantic colors rather than generated shades. */
export function neutralScale(colors: {
  foreground: string;
  secondary: string;
  muted: string;
  disabled: string;
  border: string;
  borderSubtle: string;
  raised: string;
  base: string;
  edge: string;
}): HueScale {
  return {
    100: colors.foreground,
    200: colors.secondary,
    300: colors.muted,
    400: colors.disabled,
    500: colors.border,
    600: colors.borderSubtle,
    700: colors.raised,
    800: colors.base,
    900: colors.edge,
  };
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const channels = [rgb.r, rgb.g, rgb.b].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

export function modeForBackground(color: string): Mode {
  return relativeLuminance(color) > 0.35 ? 'light' : 'dark';
}

export function edgeColor(base: string, mode: Mode): string {
  return mode === 'dark' ? darken(base, 0.55) : lighten(base, 0.8);
}
