import { groupOrder, hostGroup, UNGROUPED } from '../core/group.js';
import type { HostView } from '../core/types.js';
import { EFFORT_SETTINGS, type EffortSetting } from '../llm/effort.js';
import {
  APPROVAL_MODES,
  VISIBLE_APPROVAL_MODES,
  type ApprovalMode,
} from '../safety/modes.js';
import { formatStatus } from './format.js';
import type { CommandMenuItem, CommandMenuState } from './state.js';

export interface ModelChoice {
  id: string;
  label: string;
  description: string;
}

/** Menu steps that belong to the persistent /hosts workspace. */
export function isHostsWorkspaceKind(kind: CommandMenuState['kind']): boolean {
  return (
    kind === 'hosts' ||
    kind === 'host-pick' ||
    kind === 'group-pick' ||
    kind === 'group-target' ||
    kind === 'connect' ||
    kind === 'disconnect' ||
    kind === 'reconnect'
  );
}

const EFFORT_HELP: Record<EffortSetting, string> = {
  default: 'provider default; send no effort field',
  low: 'faster, less reasoning',
  medium: 'balanced reasoning',
  high: 'more reasoning, slower',
};

/** `undefined` means the expression cannot be represented as a term list. */
function simpleTargetTerms(expression: string): string[] | undefined {
  const trimmed = expression.trim();
  if (!trimmed) return [];
  if (/[()"']|\b(?:AND|OR|NOT)\b/i.test(trimmed)) return undefined;
  return trimmed
    .split(',')
    .map((term) => term.trim())
    .filter(Boolean);
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

export function buildModelMenu(
  models: readonly ModelChoice[],
  currentId: string | undefined,
): CommandMenuState {
  const items = models.map((model) => ({
    id: model.id,
    label: model.label,
    description: model.description,
    selected: model.id === currentId,
  }));
  return {
    kind: 'model',
    title: 'Models',
    hint: 'Enter switches the active model · Esc cancels',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildEffortMenu(current: EffortSetting): CommandMenuState {
  const items = EFFORT_SETTINGS.map((level) => ({
    id: level,
    label: level,
    description: EFFORT_HELP[level],
    selected: level === current,
  }));
  return {
    kind: 'effort',
    title: `Reasoning effort · ${current}`,
    hint: 'Saved per model · Enter applies · Esc cancels',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildPolicyMenu(current: ApprovalMode, locked: boolean): CommandMenuState {
  const items = VISIBLE_APPROVAL_MODES.map((mode) => ({
    id: mode,
    label: mode,
    description: APPROVAL_MODES[mode].description,
    selected: mode === current,
  }));
  return {
    kind: 'policy',
    title: `Approval policy · ${current}${locked ? ' (locked)' : ''}`,
    hint: locked
      ? 'Read-only lock is active. Edit approval.profile and restart to change it.'
      : 'Enter applies · Esc cancels',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildTargetMenu(
  expression: string,
  targetHosts: readonly string[],
  hosts: readonly HostView[],
): CommandMenuState {
  const tags = unique(hosts.flatMap((view) => view.host.tags));
  const groups = unique(
    hosts.flatMap((view) => (view.host.group ? [view.host.group] : [])),
  );
  const items: CommandMenuItem[] = [
    { id: 'all', label: 'all', description: 'every configured host' },
    ...hosts.map((view) => ({
      id: view.host.name,
      label: view.host.name,
      description: formatStatus(view.status),
    })),
    ...tags.map((tag) => ({
      id: `tag:${tag}`,
      label: `tag:${tag}`,
      description: 'tag',
    })),
    ...groups.map((group) => ({
      id: `group:${group}`,
      label: `group:${group}`,
      description: 'group',
    })),
  ];
  const ids = new Set(items.map((item) => item.id));
  // The sidebar writes `manual` when hosts are toggled directly. It is not an
  // expression, so start from the resolved host list instead of trying to
  // resolve the literal word.
  const manual = expression === 'manual';
  const terms = manual ? [] : simpleTargetTerms(expression);
  const representable = terms?.every((term) => ids.has(term)) ? terms : undefined;
  const selected =
    expression === 'all'
      ? ['all']
      : manual
        ? targetHosts.filter((name) => ids.has(name))
        : representable ?? targetHosts.filter((name) => ids.has(name));
  const complex = !manual && representable === undefined;
  const selectedSet = new Set(selected);
  const resolvedItems = items.map((item) => ({
    ...item,
    selected: selectedSet.has(item.id),
  }));
  return {
    kind: 'target',
    title: 'Target set',
    hint: 'Space toggles · Enter applies · Tab edits an expression · Esc cancels',
    items: resolvedItems,
    index: Math.max(0, resolvedItems.findIndex((item) => item.selected)),
    multiple: true,
    selected,
    input: {
      label: 'expression',
      value: complex ? expression : '',
      placeholder: 'optional: tag:web AND NOT tag:staging',
    },
    inputFocused: complex,
  };
}

export function buildConnectionMenu(
  kind: 'connect' | 'disconnect' | 'reconnect',
  hosts: readonly HostView[],
): CommandMenuState {
  if (kind === 'reconnect') {
    const items = hosts.map((view) => ({
      id: view.host.name,
      label: view.host.name,
      description: formatStatus(view.status),
    }));
    return {
      kind,
      title: 'Reconnect host',
      hint: 'Enter reconnects the selected host · Esc back',
      items,
      index: 0,
      multiple: false,
      selected: [],
    };
  }
  const items = [
    { id: 'all', label: 'all', description: 'every configured host' },
    ...hosts.map((view) => ({
      id: view.host.name,
      label: view.host.name,
      description: formatStatus(view.status),
    })),
  ];
  return {
    kind,
    title: kind === 'connect' ? 'Connect hosts' : 'Disconnect hosts',
    hint: `Space toggles · Enter ${kind}s · Esc back`,
    items,
    index: 0,
    multiple: true,
    selected: [],
  };
}

export function buildRunMenu(): CommandMenuState {
  return {
    kind: 'run',
    title: 'Run command',
    hint: 'Enter runs · Esc cancels · supports --sudo and --timeout',
    items: [],
    index: 0,
    multiple: false,
    selected: [],
    input: {
      label: 'command',
      value: '',
      placeholder: 'df -P -h',
    },
    inputFocused: true,
  };
}

function groupChoices(
  hosts: readonly HostView[],
  groups: readonly string[],
): Array<{ id: string; label: string; description: string }> {
  return groupOrder(
    hosts.map((view) => view.host),
    groups,
  ).map((group) => {
    const count = hosts.filter((view) => hostGroup(view.host) === group).length;
    return {
      id: group,
      label: group,
      description: `${count} host${count === 1 ? '' : 's'}`,
    };
  });
}

export function buildHostsMenu(): CommandMenuState {
  const items = [
    { id: 'add', label: 'Add host', description: 'open the host form', section: 'Hosts' },
    { id: 'edit-host', label: 'Edit host…', description: 'choose a host to edit', section: 'Hosts' },
    { id: 'delete-host', label: 'Delete host…', description: 'choose a host to remove', section: 'Hosts' },
    { id: 'connect', label: 'Connect hosts…', description: 'choose hosts to connect', section: 'Connection' },
    { id: 'disconnect', label: 'Disconnect hosts…', description: 'choose hosts to disconnect', section: 'Connection' },
    { id: 'reconnect', label: 'Reconnect host…', description: 'choose a host to reconnect', section: 'Connection' },
    { id: 'create-group', label: 'Create group', description: 'add a new group', section: 'Groups' },
    { id: 'rename-group', label: 'Rename group…', description: 'choose a group to rename', section: 'Groups' },
    { id: 'delete-group', label: 'Delete group…', description: 'choose a group to remove', section: 'Groups' },
    { id: 'move-host', label: 'Move host to group…', description: 'choose a host, then a destination', section: 'Groups' },
    { id: 'move-group-up', label: 'Move group up…', description: 'choose a group to reorder', section: 'Groups' },
    { id: 'move-group-down', label: 'Move group down…', description: 'choose a group to reorder', section: 'Groups' },
  ];
  return {
    kind: 'hosts',
    title: 'Hosts',
    hint: 'Enter selects · Esc closes',
    items,
    index: 0,
    multiple: false,
    selected: [],
  };
}

export function buildHostPickMenu(
  action: 'edit-host' | 'delete-host' | 'move-host',
  hosts: readonly HostView[],
): CommandMenuState {
  const title =
    action === 'edit-host' ? 'Edit host' : action === 'delete-host' ? 'Delete host' : 'Move host to group';
  const items = hosts.map((view) => ({
    id: view.host.name,
    label: view.host.name,
    description: `${formatStatus(view.status)} · ${hostGroup(view.host)}`,
  }));
  return {
    kind: 'host-pick',
    title,
    hint: 'Enter chooses · Esc back',
    items,
    index: 0,
    multiple: false,
    selected: [],
    action,
  };
}

export function buildGroupPickMenu(
  action: 'rename-group' | 'delete-group' | 'move-group-up' | 'move-group-down',
  hosts: readonly HostView[],
  groups: readonly string[],
): CommandMenuState {
  const title =
    action === 'rename-group'
      ? 'Rename group'
      : action === 'delete-group'
        ? 'Delete group'
        : action === 'move-group-up'
          ? 'Move group up'
          : 'Move group down';
  return {
    kind: 'group-pick',
    title,
    hint: 'Enter chooses · Esc back',
    items: groupChoices(hosts, groups).filter((item) => item.id !== UNGROUPED),
    index: 0,
    multiple: false,
    selected: [],
    action,
  };
}

export function buildGroupTargetMenu(
  hostName: string,
  hosts: readonly HostView[],
  groups: readonly string[],
): CommandMenuState {
  const items = groupChoices(hosts, groups);
  if (!items.some((item) => item.id === UNGROUPED)) {
    items.push({ id: UNGROUPED, label: UNGROUPED, description: 'no group' });
  }
  return {
    kind: 'group-target',
    title: `Move ${hostName}`,
    hint: 'Enter moves the host · Esc back',
    items,
    index: 0,
    multiple: false,
    selected: [],
    host: hostName,
  };
}
