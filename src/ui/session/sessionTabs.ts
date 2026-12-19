import type { SessionTabState } from '../state.js';

/** Fixed tab cell. Fixed widths keep the strip stable as titles change. */
export const SESSION_TAB_WIDTH = 18;
export const SESSION_TAB_NEW_WIDTH = 3;
/** Columns reserved for the overflow arrows, whether or not they render. */
export const SESSION_TAB_ARROWS_WIDTH = 2;

export interface SessionTabView extends SessionTabState {
  label: string;
}

export interface SessionTabsWindow {
  start: number;
  visible: SessionTabView[];
  hiddenLeft: number;
  hiddenRight: number;
}

/** Columns available to the title while the close control is showing. */
export const SESSION_TAB_HOVER_LABEL_WIDTH = SESSION_TAB_WIDTH - 3;

/** One line, no control characters, with the shared untitled fallback. */
export function sessionTitleText(title: string): string {
  const clean = title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean || 'Untitled';
}

/** Fit a title into one fixed-width tab, keeping a leading space for padding. */
export function sessionTabLabel(title: string, width = SESSION_TAB_WIDTH): string {
  const clean = sessionTitleText(title);
  const limit = Math.max(1, width - 1);
  const chars = Array.from(clean);
  return chars.length > limit
    ? ` ${chars.slice(0, Math.max(0, limit - 1)).join('')}…`
    : ` ${clean}`;
}

/**
 * A one-line window of the full title for a hovered tab. Long titles scroll
 * through the label with a short gap; short titles keep the normal padding.
 */
export function sessionTabHoverLabel(
  title: string,
  width = SESSION_TAB_HOVER_LABEL_WIDTH,
  offset = 0,
): string {
  const clean = sessionTitleText(title);
  const limit = Math.max(1, width - 1);
  const chars = Array.from(clean);
  if (width <= 0) return '';
  if (chars.length <= limit) return ` ${clean}`;
  // A leading pad and a short gap make the wrap readable.
  const loop = Array.from(` ${clean}   `);
  const start = ((Math.trunc(offset) % loop.length) + loop.length) % loop.length;
  return Array.from({ length: width }, (_, index) => loop[(start + index) % loop.length]).join('');
}

/** Select a window of fixed-width tabs. The caller keeps the active tab in view. */
export function sessionTabWindow(
  tabs: readonly SessionTabState[],
  start: number,
  availableWidth: number,
): SessionTabsWindow {
  const maxVisible = Math.max(1, Math.floor(availableWidth / SESSION_TAB_WIDTH));
  const maxStart = Math.max(0, tabs.length - maxVisible);
  const nextStart = Math.max(0, Math.min(maxStart, Math.trunc(start)));
  const visible = tabs
    .slice(nextStart, nextStart + maxVisible)
    .map((tab) => ({ ...tab, label: sessionTabLabel(tab.title) }));
  return {
    start: nextStart,
    visible,
    hiddenLeft: nextStart,
    hiddenRight: Math.max(0, tabs.length - nextStart - visible.length),
  };
}
