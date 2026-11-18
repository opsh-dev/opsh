import type { HostConfig } from '../config/types.js';

export const UNGROUPED = 'ungrouped';

/** A host belongs to `group` when set, otherwise its first tag, otherwise ungrouped. */
export function hostGroup(host: HostConfig): string {
  return host.group?.trim() || host.tags[0]?.trim() || UNGROUPED;
}

/** Persisted order first, then any group only present on a host; ungrouped last. */
export function groupOrder(
  hosts: readonly HostConfig[],
  groups: readonly string[],
): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const push = (value: string): void => {
    const name = value.trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    order.push(name);
  };
  for (const group of groups) push(group);
  for (const host of hosts) push(hostGroup(host));
  const ungrouped = order.indexOf(UNGROUPED);
  if (ungrouped >= 0) {
    order.splice(ungrouped, 1);
    order.push(UNGROUPED);
  }
  return order;
}

/**
 * Move a named group relative to `target`: downward drags insert after the
 * target, upward drags insert before it. Null/`ungrouped` moves it last.
 * Returns a new list without the synthetic ungrouped bucket.
 */
export function reorderGroup(
  order: readonly string[],
  source: string,
  target: string | null,
): string[] {
  const named = order.filter((group) => group !== UNGROUPED);
  const from = named.indexOf(source);
  if (source === UNGROUPED || from < 0) return named;
  const targetName = target?.trim() || null;
  if (targetName === source) return named;
  const targetIndex = targetName ? named.indexOf(targetName) : -1;
  const movingDown = targetIndex > from;
  named.splice(from, 1);
  let insertAt = named.length;
  if (targetIndex >= 0) {
    const at = named.indexOf(targetName!);
    if (at >= 0) insertAt = movingDown ? at + 1 : at;
  }
  named.splice(insertAt, 0, source);
  return named;
}
