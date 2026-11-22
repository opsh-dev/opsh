/**
 * Shared visual and interaction constants. Colors live in `theme.ts`; this
 * module owns geometry, border style, glyphs, and key-label wording so menus
 * and modals cannot drift apart.
 */

export const BORDER_STYLE = 'single' as const;

export const SPACING = {
  none: 0,
  xs: 1,
  sm: 2,
} as const;

export const OVERLAY = {
  minWidth: 12,
  menuWidth: 72,
  listWidth: 88,
  workspaceWidth: 96,
  maxHeightInset: 2,
} as const;

/**
 * Rows consumed by the shared overlay chrome. Every overlay subtracts these
 * from its height budget so crowded pickers scroll instead of clipping their
 * border or footer.
 */
export const OVERLAY_ROWS = {
  border: 2,
  title: 1,
  subtitle: 1,
  hints: 1,
  footer: 1,
} as const;

export function overlayBodyRows(
  maxHeight: number,
  options: {
    subtitle?: boolean;
    hints?: boolean;
    footer?: boolean;
    extra?: number;
  } = {},
): number {
  const chrome =
    OVERLAY_ROWS.border +
    OVERLAY_ROWS.title +
    (options.subtitle ? OVERLAY_ROWS.subtitle : 0) +
    (options.hints ? OVERLAY_ROWS.hints : 0) +
    (options.footer ? OVERLAY_ROWS.footer : 0) +
    (options.extra ?? 0);
  return Math.max(1, maxHeight - chrome);
}

export const BREAKPOINTS = {
  sidebarLabel: 24,
  paletteHint: 32,
  usage: 40,
  minimal: 50,
  transcriptTarget: 64,
  compact: 72,
} as const;

export const DIM_OPACITY = 0.4;

/** One narrow, single-cell glyph set for every TUI surface. */
export const GLYPHS = {
  brand: '❯',
  cursor: '›',
  target: '▌',
  current: '●',
  connected: '●',
  connecting: '◐',
  reconnecting: '◌',
  idle: '○',
  failed: '✗',
  blocked: '■',
  timeout: '!',
  expand: '▾',
  collapse: '▸',
  plus: '+',
  minus: '−',
  chevronLeft: '‹',
  chevronRight: '›',
  mask: '•',
  swatch: '■',
  dash: '—',
  reconnect: '↻',
  gutter: '│',
  rule: '─',
  read: '→',
  write: '←',
  plan: '◇',
  assistant: '◆',
  command: '$',
  notice: '•',
  ready: '∴',
  separator: ' · ',
  ellipsis: '…',
  checked: '[x]',
  unchecked: '[ ]',
  active: ' · active',
  moreUp: '↑',
  moreDown: '↓',
  page: '…',
  success: '✓',
  warning: '!',
} as const;

/** Braille spinner shared by the info bar and live turn summary. */
export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

export type KeyHint = { keys: string; label: string };

export const KEY_LABELS = {
  escape: 'Esc',
  enter: 'Enter',
  tab: 'Tab',
  shiftTab: 'Shift+Tab',
  upDown: '↑/↓',
  leftRight: '←/→',
  /** Compact page label for footers that share a row with several hints. */
  pageCompact: 'PgUp/Dn',
  space: 'Space',
  ctrlP: 'Ctrl+P',
  ctrlO: 'Ctrl+O',
  ctrlB: 'Ctrl+B',
  ctrlC: 'Ctrl+C',
  ctrlJ: 'Ctrl+J',
  ctrlS: 'Ctrl+S',
  ctrlEnd: 'Ctrl+End',
} as const;

export const HINTS = {
  close: { keys: KEY_LABELS.escape, label: 'close' },
  cancel: { keys: KEY_LABELS.escape, label: 'cancel' },
  back: { keys: KEY_LABELS.escape, label: 'back' },
  move: { keys: KEY_LABELS.upDown, label: 'move' },
  select: { keys: KEY_LABELS.enter, label: 'select' },
  apply: { keys: KEY_LABELS.enter, label: 'apply' },
  submit: { keys: KEY_LABELS.enter, label: 'submit' },
  toggle: { keys: KEY_LABELS.space, label: 'toggle' },
  switch: { keys: KEY_LABELS.tab, label: 'switch' },
  page: { keys: KEY_LABELS.pageCompact, label: 'page' },
} as const;

/**
 * Keep a footer on one line. Arrow navigation is the first hint to go because
 * it is the most conventional; the primary action and Esc stay visible.
 */
export function fitHints(hints: readonly KeyHint[], contentWidth: number): KeyHint[] {
  if (hintText(hints).length <= contentWidth) return [...hints];
  const withoutMove = hints.filter(
    (hint) => hint.keys !== HINTS.move.keys || hint.label !== HINTS.move.label,
  );
  return hintText(withoutMove).length <= contentWidth
    ? withoutMove
    : withoutMove.slice(0, 3);
}

/** Format a key hint consistently: `Esc close`, `↑/↓ move`. */
export function keyHint(keys: string, label: string): string {
  return `${keys} ${label}`;
}

export function hintText(hints: readonly KeyHint[]): string {
  return hints.map((hint) => keyHint(hint.keys, hint.label)).join(' · ');
}

/** Clamp an overlay to its pane and the shared max width. */
export function overlayWidth(available: number, max: number = OVERLAY.menuWidth): number {
  return Math.max(OVERLAY.minWidth, Math.min(max, Math.max(OVERLAY.minWidth, available - 4)));
}

/** Width for a centered approval/list panel inside a transcript pane. */
export function panelWidth(available: number): number {
  return overlayWidth(available, OVERLAY.listWidth);
}
