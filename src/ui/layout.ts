import { promptTextWidth } from './input/promptText.js';

/** Pure geometry for the main TUI frame. */
export interface AppLayout {
  appWidth: number;
  requestedSidebar: number;
  maxSidebar: number;
  sidebarWidth: number;
  paneGap: number;
  transcriptWidth: number;
  promptWidth: number;
  headerHeight: number;
  tabBarHeight: number;
  contentHeight: number;
  bodyHeight: number;
  /** Permanent status row below the prompt. */
  infoBarHeight: number;
  maxInputLines: number;
}

export function computeLayout(
  columns: number,
  rows: number,
  sidebarHidden = false,
  sidebarOverride?: number,
  tabBarRows = 0,
): AppLayout {
  // Use the full terminal width. The frame's components keep one column of
  // inner padding on each side, so the visible inset stays small without an
  // outer margin. This matches the full-width root used by opencode.
  const appWidth = Math.max(1, columns);
  const requestedSidebar = Math.min(32, Math.max(21, Math.floor(appWidth * 0.25)));
  // Leave room for a usable transcript, and never let the sidebar take more
  // than half the frame.
  const maxSidebar = Math.max(
    0,
    Math.min(64, Math.floor(appWidth / 2), appWidth - 41),
  );
  const defaultSidebar = Math.min(requestedSidebar, maxSidebar);
  const requested =
    sidebarOverride !== undefined && Number.isFinite(sidebarOverride)
      ? Math.round(sidebarOverride)
      : defaultSidebar;
  const sidebarWidth =
    sidebarHidden || maxSidebar < 18
      ? 0
      : Math.max(18, Math.min(requested, maxSidebar));
  const paneGap = sidebarWidth > 0 ? 1 : 0;
  const transcriptWidth = Math.max(12, appWidth - sidebarWidth - paneGap);
  const promptWidth = promptTextWidth(transcriptWidth);
  const tabBarHeight = Math.max(0, Math.floor(tabBarRows));
  const headerHeight = 2 + tabBarHeight;
  const infoBarHeight = 1;
  const contentHeight = Math.max(1, rows - headerHeight - infoBarHeight);
  // Input bar: top rule, prompt row, spacer, status row, bottom rule.
  const inputBarHeight = 5;
  const bodyHeight = Math.max(1, contentHeight - inputBarHeight);
  const maxInputLines = Math.max(1, Math.min(8, bodyHeight + 1));
  return {
    appWidth,
    requestedSidebar,
    maxSidebar,
    sidebarWidth,
    paneGap,
    transcriptWidth,
    promptWidth,
    headerHeight,
    tabBarHeight,
    contentHeight,
    bodyHeight,
    infoBarHeight,
    maxInputLines,
  };
}
