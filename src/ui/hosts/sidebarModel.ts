import type { HostView } from '../../core/types.js';
import { groupOrder, hostGroup, UNGROUPED } from '../../core/group.js';

export type SidebarEntry =
  | { kind: 'group'; key: string; label: string }
  | { kind: 'gap'; key: string }
  | { kind: 'empty'; key: string; group: string }
  | { kind: 'host'; key: string; index: number; view: HostView };

export interface SidebarWindow {
  /** Entries that fit in the available rows. */
  visible: SidebarEntry[];
  /** Index of the first visible entry. */
  start: number;
  /** Hosts hidden above the window (group headings and gaps are not counted). */
  hiddenAbove: number;
  /** Hosts hidden below the window. */
  hiddenBelow: number;
}

/** Flatten hosts into renderable rows: group heading, gap, host, or empty group. */
export function buildSidebarEntries(
  hosts: readonly HostView[],
  groups: readonly string[] = [],
  gaps = true,
): SidebarEntry[] {
  const members = new Map<string, Array<{ index: number; view: HostView }>>();
  hosts.forEach((view, index) => {
    const group = hostGroup(view.host);
    const list = members.get(group) ?? [];
    list.push({ index, view });
    members.set(group, list);
  });

  const entries: SidebarEntry[] = [];
  let emitted = false;
  for (const group of groupOrder(hosts.map((view) => view.host), groups)) {
    const list = members.get(group) ?? [];
    if (list.length === 0 && group === UNGROUPED) continue;
    if (emitted && gaps) entries.push({ kind: 'gap', key: `gap-${group}` });
    entries.push({ kind: 'group', key: `g-${group}`, label: group });
    if (list.length === 0) {
      entries.push({ kind: 'empty', key: `empty-${group}`, group });
    } else {
      for (const { index, view } of list) {
        entries.push({ kind: 'host', key: view.host.name, index, view });
      }
    }
    emitted = true;
  }
  return entries;
}

function countHosts(entries: readonly SidebarEntry[]): number {
  let count = 0;
  for (const entry of entries) if (entry.kind === 'host') count += 1;
  return count;
}

/**
 * Keep the selected host inside the window without moving the list on every
 * keypress: the window only scrolls when the cursor crosses an edge.
 */
export function windowSidebar(
  entries: readonly SidebarEntry[],
  selectedIndex: number,
  windowSize: number,
  scrollStart = 0,
): SidebarWindow {
  const size = Math.max(1, Math.floor(windowSize));
  const maxStart = Math.max(0, entries.length - size);
  let start = Math.min(Math.max(0, scrollStart), maxStart);
  const cursor = entries.findIndex(
    (entry) => entry.kind === 'host' && entry.index === selectedIndex,
  );
  if (cursor >= 0) {
    if (cursor < start) start = cursor;
    else if (cursor >= start + size) start = cursor - size + 1;
  }
  start = Math.min(Math.max(0, start), maxStart);
  // If the window starts at the first host of a group, pull in its heading so
  // the group name does not disappear while its hosts are on screen.
  if (
    start > 0 &&
    entries[start]?.kind === 'host' &&
    entries[start - 1]?.kind === 'group'
  ) {
    start -= 1;
  }
  return {
    visible: entries.slice(start, start + size),
    start,
    hiddenAbove: countHosts(entries.slice(0, start)),
    hiddenBelow: countHosts(entries.slice(start + size)),
  };
}

/**
 * What fits on the one-row `HOSTS ●2   3/12 targeted` heading of `width`
 * columns. The word goes first, then the connected count; it never wraps.
 */
export function sidebarHeading(
  width: number,
  connected: number,
  targeted: number,
  total: number,
): { showConnected: boolean; showTargetLabel: boolean } {
  const base = 'HOSTS '.length + `${targeted}/${total}`.length;
  const count = connected > 0 ? ` ●${connected}`.length : 0;
  const showConnected = count > 0 && base + count <= width;
  const used = base + (showConnected ? count : 0);
  return { showConnected, showTargetLabel: total > 0 && used + ' targeted'.length <= width };
}
