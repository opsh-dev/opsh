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
  /** Menus fit their content between these two widths. */
  menuMinWidth: 24,
  menuWidth: 72,
  /** The command palette, approvals, and other dialogs. */
  listWidth: 88,
  /** The two-pane /hosts workspace. */
  workspaceWidth: 96,
  maxHeightInset: 2,
} as const;

/**
 * Columns consumed by the overlay frame: the left and right border plus one
 * column of horizontal padding on each side.
 */
export const OVERLAY_CHROME_COLUMNS = 4;

/** Columns consumed by the bordered text panel inside a `TextDialog`. */
export const TEXT_PANEL_CHROME_COLUMNS = 4;

/** Usable content columns inside an `OverlayFrame` of `width` columns. */
export function overlayContentWidth(width: number): number {
  return Math.max(1, width - OVERLAY_CHROME_COLUMNS);
}

/**
 * Rows consumed by the shared overlay chrome. Every overlay subtracts these
 * from its height budget so crowded pickers scroll instead of clipping their
 * border or footer.
 */
export const OVERLAY_ROWS = {
  border: 2,
  title: 1,
  subtitle: 1,
  footer: 1,
} as const;

export function overlayBodyRows(
  maxHeight: number,
  options: {
    subtitle?: boolean;
    footer?: boolean;
    extra?: number;
  } = {},
): number {
  const chrome =
    OVERLAY_ROWS.border +
    OVERLAY_ROWS.title +
    (options.subtitle ? OVERLAY_ROWS.subtitle : 0) +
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
  close: '×',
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
  upgrade: '→',
  rule: '─',
  read: '→',
  write: '←',
  plan: '◇',
  branch: '⑂',
  assistant: '◆',
  command: '$',
  notice: '•',
  ready: '∴',
  separator: ' · ',
  breadcrumb: ' › ',
  ellipsis: '…',
  checked: '[x]',
  unchecked: '[ ]',
  moreUp: '↑',
  moreDown: '↓',
  page: '…',
  success: '✓',
  warning: '!',
} as const;

/** Braille spinner shared by the info bar and live turn summary. */
export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

export const KEY_LABELS = {
  escape: 'Esc',
  enter: 'Enter',
  tab: 'Tab',
  shiftTab: 'Shift+Tab',
  upDown: '↑/↓',
  leftRight: '←/→',
  space: 'Space',
  ctrlP: 'Ctrl+P',
  ctrlO: 'Ctrl+O',
  ctrlB: 'Ctrl+B',
  ctrlC: 'Ctrl+C',
  ctrlD: 'Ctrl+D',
  ctrlR: 'Ctrl+R',
  ctrlS: 'Ctrl+S',
  ctrlEnd: 'Ctrl+End',
} as const;

/** Overflow row for a windowed list: `↑ 3 more`, `↓ 2 more`. */
export function moreLabel(direction: 'up' | 'down', count: number): string {
  return `${direction === 'up' ? GLYPHS.moreUp : GLYPHS.moreDown} ${count} more`;
}

/** Clamp an overlay to its pane and the shared max width. */
export function overlayWidth(available: number, max: number = OVERLAY.menuWidth): number {
  return Math.max(OVERLAY.minWidth, Math.min(max, Math.max(OVERLAY.minWidth, available - 4)));
}

/** Width for a centered approval/list panel inside a transcript pane. */
export function panelWidth(available: number): number {
  return overlayWidth(available, OVERLAY.listWidth);
}

/** Width of a menu whose content needs `columns`, inside a pane of `available`. */
export function menuWidth(available: number, columns: number, max: number = OVERLAY.menuWidth): number {
  const wanted = Math.max(OVERLAY.menuMinWidth, columns + OVERLAY_CHROME_COLUMNS);
  return overlayWidth(available, Math.min(max, wanted));
}
