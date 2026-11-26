import type { SessionTabState } from './state.js';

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

/** Fit a title into one fixed-width tab, keeping a leading space for padding. */
export function sessionTabLabel(title: string, width = SESSION_TAB_WIDTH): string {
  const clean = title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return ' Untitled';
  const limit = Math.max(1, width - 1);
  return clean.length > limit ? ` ${clean.slice(0, Math.max(0, limit - 1))}…` : ` ${clean}`;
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
