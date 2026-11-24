import { UNGROUPED } from '../../core/group.js';
import type { HostView } from '../../core/types.js';

export type HostActionId =
  | 'connect'
  | 'disconnect'
  | 'reconnect'
  | 'target'
  | 'edit-host'
  | 'delete-host'
  | 'move-host';

export type GroupActionId =
  | 'add'
  | 'rename-group'
  | 'move-group-up'
  | 'move-group-down'
  | 'delete-group';

/** Wording for an action that first asks which host or group it applies to. */
export const PICK_LABELS = {
  'edit-host': 'Edit host',
  'delete-host': 'Delete host',
  'move-host': 'Move host to group',
  connect: 'Connect hosts',
  disconnect: 'Disconnect hosts',
  reconnect: 'Reconnect host',
  'rename-group': 'Rename group',
  'delete-group': 'Delete group',
  'move-group-up': 'Move group up',
  'move-group-down': 'Move group down',
} as const satisfies Partial<Record<HostActionId | GroupActionId, string>>;

export type PickAction = keyof typeof PICK_LABELS;

function isOnline(status: HostView['status']): boolean {
  return status === 'connected' || status === 'connecting' || status === 'reconnecting';
}

/** Actions that apply to one host in its current state. */
export function hostActions(
  status: HostView['status'],
  targeted: boolean,
): Array<{ id: HostActionId; label: string }> {
  return [
    ...(isOnline(status)
      ? [
          { id: 'disconnect' as const, label: 'Disconnect' },
          { id: 'reconnect' as const, label: 'Reconnect' },
        ]
      : [{ id: 'connect' as const, label: 'Connect' }]),
    { id: 'target', label: targeted ? 'Untarget' : 'Target' },
    { id: 'edit-host', label: 'Edit' },
    { id: 'delete-host', label: 'Delete' },
  ];
}

/** Actions that apply to one group at its current position in `order`. */
export function groupActions(
  group: string,
  order: readonly string[],
): Array<{ id: GroupActionId; label: string }> {
  const named = order.filter((name) => name !== UNGROUPED);
  const index = named.indexOf(group);
  return [
    { id: 'add', label: 'Add host' },
    ...(index >= 0 ? [{ id: 'rename-group' as const, label: 'Rename' }] : []),
    ...(index > 0 ? [{ id: 'move-group-up' as const, label: 'Move up' }] : []),
    ...(index >= 0 && index < named.length - 1
      ? [{ id: 'move-group-down' as const, label: 'Move down' }]
      : []),
    ...(index >= 0 ? [{ id: 'delete-group' as const, label: 'Delete' }] : []),
  ];
}
