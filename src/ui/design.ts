/**
 * Shared visual and interaction constants. Colors live in `theme.ts`; this
 * module owns geometry, border style, glyphs, and key-label wording so menus
 * and modals cannot drift apart.
 */

export const BORDER_STYLE = 'single' as const;

function edgeRule(horizontal: string) {
  return {
    topLeft: horizontal,
    topRight: horizontal,
    bottomLeft: horizontal,
    bottomRight: horizontal,
    horizontal,
    vertical: ' ',
    topT: horizontal,
    bottomT: horizontal,
    leftT: ' ',
    rightT: ' ',
    cross: horizontal,
  };
}

/**
 * Rules drawn on the outer edge of their row, so a filled panel ends exactly at
 * its rules. A `single` rule sits mid-row and lets the fill spill past it.
 */
export const EDGE_BORDER = {
  top: edgeRule('▔'),
  bottom: edgeRule('▁'),
} as const;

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
  hints: 1,
} as const;

export function overlayBodyRows(
  maxHeight: number,
  options: {
    subtitle?: boolean;
    hints?: boolean;
    extra?: number;
  } = {},
): number {
  const chrome =
    OVERLAY_ROWS.border +
    OVERLAY_ROWS.title +
    (options.subtitle ? OVERLAY_ROWS.subtitle : 0) +
    (options.hints ? OVERLAY_ROWS.hints : 0) +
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
  yes: 'y',
  no: 'n',
  edit: 'e',
} as const;

/**
 * The footer vocabulary. One meaning per label. Menus only hint keys that are
 * not conventional (`Space toggle`, `Tab edit`): arrows, Enter, and Esc work
 * the same everywhere and are never listed. Dialogs list their decision keys.
 *
 * - `Esc back` returns to the previous step of a dialog.
 * - `Esc cancel` abandons an edit or a pending input.
 * - `Enter select` picks a row; `submit` sends typed input; `save` persists a
 *   form.
 */
export const HINTS = {
  cancel: { keys: KEY_LABELS.escape, label: 'cancel' },
  back: { keys: KEY_LABELS.escape, label: 'back' },
  move: { keys: KEY_LABELS.upDown, label: 'move' },
  select: { keys: KEY_LABELS.enter, label: 'select' },
  submit: { keys: KEY_LABELS.enter, label: 'submit' },
  save: { keys: KEY_LABELS.enter, label: 'save' },
  toggle: { keys: KEY_LABELS.space, label: 'toggle' },
  switch: { keys: KEY_LABELS.tab, label: 'switch' },
  nextField: { keys: KEY_LABELS.tab, label: 'next field' },
  focusInput: { keys: KEY_LABELS.tab, label: 'edit' },
  focusList: { keys: KEY_LABELS.tab, label: 'list' },
  page: { keys: KEY_LABELS.pageCompact, label: 'page' },
  approve: { keys: KEY_LABELS.yes, label: 'approve' },
  confirm: { keys: KEY_LABELS.yes, label: 'confirm' },
  editPlan: { keys: KEY_LABELS.edit, label: 'edit' },
  approveEdit: { keys: KEY_LABELS.ctrlS, label: 'approve' },
  deny: { keys: `${KEY_LABELS.no}/${KEY_LABELS.escape}`, label: 'deny' },
  decline: { keys: `${KEY_LABELS.no}/${KEY_LABELS.escape}`, label: 'cancel' },
} as const;

function isEscapeHint(hint: KeyHint): boolean {
  return hint.keys.split('/').includes(KEY_LABELS.escape);
}

function isMoveHint(hint: KeyHint): boolean {
  return hint.keys === HINTS.move.keys && hint.label === HINTS.move.label;
}

/**
 * Keep a footer on one line. Arrow navigation is the first hint to go because
 * it is the most conventional, then secondary hints from the end. The primary
 * action (the first remaining hint) and the Esc hint always stay visible.
 */
export function fitHints(hints: readonly KeyHint[], contentWidth: number): KeyHint[] {
  if (hintText(hints).length <= contentWidth) return [...hints];
  const kept = hints.filter((hint) => !isMoveHint(hint));
  const primary = kept[0];
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    if (hintText(kept).length <= contentWidth) break;
    const hint = kept[index]!;
    if (hint === primary || isEscapeHint(hint)) continue;
    kept.splice(index, 1);
  }
  return kept;
}

/** Overflow row for a windowed list: `↑ 3 more`, `↓ 2 more`. */
export function moreLabel(direction: 'up' | 'down', count: number): string {
  return `${direction === 'up' ? GLYPHS.moreUp : GLYPHS.moreDown} ${count} more`;
}

/** Format a key hint consistently: `Esc close`, `↑/↓ move`. */
export function keyHint(keys: string, label: string): string {
  return `${keys} ${label}`;
}

export function hintText(hints: readonly KeyHint[]): string {
  return hints.map((hint) => keyHint(hint.keys, hint.label)).join(GLYPHS.separator);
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
