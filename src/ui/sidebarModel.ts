import type { HostView } from '../core/types.js';

export type SidebarEntry =
  | { kind: 'group'; key: string; label: string }
  | { kind: 'gap'; key: string }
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

function groupOf(view: HostView): string {
  return view.host.group ?? view.host.tags[0] ?? 'ungrouped';
}

/** Flatten hosts into renderable rows: group heading, gap, then one row per host. */
export function buildSidebarEntries(
  hosts: readonly HostView[],
  gaps = true,
): SidebarEntry[] {
  const entries: SidebarEntry[] = [];
  let lastGroup: string | undefined;
  hosts.forEach((view, index) => {
    const group = groupOf(view);
    if (group !== lastGroup) {
      if (lastGroup !== undefined && gaps) {
        entries.push({ kind: 'gap', key: `gap-${group}-${index}` });
      }
      entries.push({ kind: 'group', key: `g-${group}-${index}`, label: group });
      lastGroup = group;
    }
    entries.push({ kind: 'host', key: view.host.name, index, view });
  });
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
