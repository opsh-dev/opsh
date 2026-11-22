import { groupOrder, hostGroup, UNGROUPED } from '../core/group.js';
import type { HostView } from '../core/types.js';
import { EFFORT_SETTINGS, type EffortSetting } from '../llm/effort.js';
import { APPROVAL_MODES, APPROVAL_MODE_ORDER, type ApprovalMode } from '../safety/modes.js';
import { GLYPHS } from './design.js';
import { formatStatus } from './format.js';
import type { CommandMenuItem, CommandMenuState } from './state.js';

export interface ModelChoice {
  id: string;
  label: string;
  description?: string;
  /** Catalog provider that owns the model, for provider-aware selection. */
  provider?: string;
  /** Heading used to group the row in /models. */
  section?: string;
}

/** A catalog provider shown by the preset picker. */
export interface ProviderChoice {
  id: string;
  name: string;
  /** Offer a separate "set/update API key" row in the model picker. */
  canSetKey: boolean;
  /** Offer "disconnect provider" when a stored key can be removed. */
  canDisconnect: boolean;
  models: ModelChoice[];
}

/** Section heading for models declared under `llm.models`. */
export const CUSTOM_MODEL_SECTION = 'Custom';
/** Root-menu row that opens the provider preset picker. */
export const PROVIDERS_MENU_ITEM = '__providers';
/** Provider-model row that replaces a stored API key. */
export const SET_KEY_MENU_ITEM = '__set-key';
/** Provider-model row that removes a stored API key. */
export const DISCONNECT_MENU_ITEM = '__disconnect';
/** Model-menu row that opens the configured-model removal picker. */
export const REMOVE_CONFIGURED_MENU_ITEM = '__remove-configured';
/** Model-menu row that opens the provider disconnect picker. */
export const DISCONNECT_PROVIDER_MENU_ITEM = '__disconnect-provider';
/** Synthetic row shown when a search has no matches. */
export const NO_MATCH_MENU_ITEM = '__no-match';

/** Short breadcrumb shown above a nested picker. */
export function menuBreadcrumb(menu: Pick<CommandMenuState, 'kind'>): string | undefined {
  switch (menu.kind) {
    // The root menu title already names the top-level section. Only nested
    // steps carry a breadcrumb, and it names the parent, not the current title.
    case 'remove-model':
    case 'provider':
    case 'provider-disconnect':
    case 'provider-model':
      return 'Models';
    case 'host-pick':
    case 'group-pick':
    case 'group-target':
    case 'connect':
    case 'disconnect':
    case 'reconnect':
      return 'Hosts';
    default:
      return undefined;
  }
}

/** Filter searchable menu rows by their visible label. */
/** Empty-state wording shared by floating menus and the /hosts workspace. */
export function menuEmptyMessage(menu: Pick<CommandMenuState, 'kind'>): string {
  switch (menu.kind) {
    case 'model':
    case 'remove-model':
    case 'provider-model':
      return 'No models available';
    case 'provider':
    case 'provider-disconnect':
      return 'No providers available';
    case 'host-pick':
    case 'connect':
    case 'disconnect':
    case 'reconnect':
      return 'No hosts available';
    case 'group-pick':
    case 'group-target':
      return 'No groups available';
    case 'target':
      return 'No targets available';
    case 'effort':
      return 'No effort levels available';
    case 'policy':
      return 'No modes available';
    default:
      return 'No actions available';
  }
}

export function filterMenuItems(
  items: readonly CommandMenuItem[],
  query: string,
): CommandMenuItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  const matches = items.filter((item) => item.label.toLowerCase().includes(needle));
  return matches.length > 0
    ? matches
    : [
        {
          id: NO_MATCH_MENU_ITEM,
          label: 'No matches',
        },
      ];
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

/** Host row shared by target, connection, and host-pick menus. */
function hostItem(view: HostView): CommandMenuItem {
  const group = hostGroup(view.host);
  return {
    id: view.host.name,
    label: view.host.name,
    status: view.status,
    ...(group !== UNGROUPED ? { description: group } : {}),
  };
}

export function buildModelMenu(
  models: readonly ModelChoice[],
  currentId: string | undefined,
  hasProviders = false,
  hasConfigured = false,
  hasDisconnectable = false,
): CommandMenuState {
  const items: CommandMenuItem[] = models.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.provider ? { providerId: model.provider } : {}),
    ...(model.section ? { section: model.section } : {}),
    selected: model.id === currentId,
  }));
  const customEnd = items.reduce(
    (last, item, index) => (item.section === CUSTOM_MODEL_SECTION ? index : last),
    -1,
  );
  if (hasConfigured) {
    items.splice(customEnd + 1, 0, {
      id: REMOVE_CONFIGURED_MENU_ITEM,
      label: `Remove configured model${GLYPHS.ellipsis}`,
      section: CUSTOM_MODEL_SECTION,
    });
  }
  if (hasProviders) {
    items.push({
      id: PROVIDERS_MENU_ITEM,
      label: `Connect a provider${GLYPHS.ellipsis}`,
      section: 'Providers',
    });
  }
  if (hasDisconnectable) {
    items.push({
      id: DISCONNECT_PROVIDER_MENU_ITEM,
      label: `Disconnect a provider${GLYPHS.ellipsis}`,
      section: 'Providers',
    });
  }
  return {
    kind: 'model',
    title: 'Models',
    hint: 'Search and choose the active model',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
    input: { label: 'search', value: '', placeholder: 'model name' },
    inputFocused: true,
    search: true,
    allItems: items,
  };
}

export function buildRemoveConfiguredModelMenu(
  models: readonly ModelChoice[],
  currentId: string | undefined,
): CommandMenuState {
  const items: CommandMenuItem[] = models.map((model) => ({
    id: model.id,
    label: model.label,
    selected: model.id === currentId,
  }));
  return {
    kind: 'remove-model',
    title: 'Remove configured model',
    hint: 'Remove a saved model entry',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
    input: { label: 'search', value: '', placeholder: 'model name' },
    inputFocused: true,
    search: true,
    allItems: items,
  };
}

export function buildProviderMenu(providers: readonly ProviderChoice[]): CommandMenuState {
  const items = providers.map((provider) => ({
    id: provider.id,
    label: provider.name,
  }));
  return {
    kind: 'provider',
    title: 'Connect a provider',
    hint: 'Choose a provider preset',
    items,
    index: 0,
    multiple: false,
    selected: [],
    input: { label: 'search', value: '', placeholder: 'provider name' },
    inputFocused: true,
    search: true,
    allItems: items,
  };
}

export function buildDisconnectProviderMenu(
  providers: readonly ProviderChoice[],
): CommandMenuState {
  const items = providers.map((provider) => ({
    id: provider.id,
    label: provider.name,
  }));
  return {
    kind: 'provider-disconnect',
    title: 'Disconnect a provider',
    hint: 'Remove a stored provider key',
    items,
    index: 0,
    multiple: false,
    selected: [],
    input: { label: 'search', value: '', placeholder: 'provider name' },
    inputFocused: true,
    search: true,
    allItems: items,
  };
}

export function buildProviderModelMenu(
  provider: ProviderChoice,
  currentId: string | undefined,
): CommandMenuState {
  const items: CommandMenuItem[] = provider.models.map((model) => ({
    id: model.id,
    label: model.label,
    selected: model.id === currentId,
  }));
  if (provider.canSetKey) {
    items.push({
      id: SET_KEY_MENU_ITEM,
      label: `Set/update API key${GLYPHS.ellipsis}`,
    });
  }
  if (provider.canDisconnect) {
    items.push({
      id: DISCONNECT_MENU_ITEM,
      label: `Disconnect provider${GLYPHS.ellipsis}`,
    });
  }
  return {
    kind: 'provider-model',
    title: provider.name,
    hint: 'Choose a model for this provider',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
    provider: provider.id,
    input: { label: 'search', value: '', placeholder: 'model name' },
    inputFocused: true,
    search: true,
    allItems: items,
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
    hint: 'Saved per model',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildPolicyMenu(current: ApprovalMode, locked: boolean): CommandMenuState {
  const items = APPROVAL_MODE_ORDER.map((mode) => ({
    id: mode,
    label: formatStatus(mode),
    description: APPROVAL_MODES[mode].description,
    selected: mode === current,
  }));
  return {
    kind: 'policy',
    title: `Approval mode · ${formatStatus(current)}${locked ? ' (locked)' : ''}`,
    hint: locked
      ? 'Locked by config; edit approval.profile'
      : 'Applies to the next prompt',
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
    ...hosts.map(hostItem),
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
    hint: 'Choose hosts, tags, or groups',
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
    const items = hosts.map(hostItem);
    return {
      kind,
      title: 'Reconnect host',
      hint: 'Choose a host to reconnect',
      items,
      index: 0,
      multiple: false,
      selected: [],
    };
  }
  const items = [
    { id: 'all', label: 'all', description: 'every configured host' },
    ...hosts.map(hostItem),
  ];
  return {
    kind,
    title: kind === 'connect' ? 'Connect hosts' : 'Disconnect hosts',
    hint: kind === 'connect' ? 'Choose hosts to connect' : 'Choose hosts to disconnect',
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
    hint: 'Direct run · supports --sudo and --timeout',
    items: [],
    index: 0,
    multiple: false,
    selected: [],
    listHidden: true,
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
    { id: 'edit-host', label: `Edit host${GLYPHS.ellipsis}`, description: 'choose a host to edit', section: 'Hosts' },
    { id: 'delete-host', label: `Delete host${GLYPHS.ellipsis}`, description: 'choose a host to remove', section: 'Hosts' },
    { id: 'connect', label: `Connect hosts${GLYPHS.ellipsis}`, description: 'choose hosts to connect', section: 'Connection' },
    { id: 'disconnect', label: `Disconnect hosts${GLYPHS.ellipsis}`, description: 'choose hosts to disconnect', section: 'Connection' },
    { id: 'reconnect', label: `Reconnect host${GLYPHS.ellipsis}`, description: 'choose a host to reconnect', section: 'Connection' },
    { id: 'create-group', label: 'Create group', description: 'add a new group', section: 'Groups' },
    { id: 'rename-group', label: `Rename group${GLYPHS.ellipsis}`, description: 'choose a group to rename', section: 'Groups' },
    { id: 'delete-group', label: `Delete group${GLYPHS.ellipsis}`, description: 'choose a group to remove', section: 'Groups' },
    { id: 'move-host', label: `Move host to group${GLYPHS.ellipsis}`, description: 'choose a host, then a destination', section: 'Groups' },
    { id: 'move-group-up', label: `Move group up${GLYPHS.ellipsis}`, description: 'choose a group to reorder', section: 'Groups' },
    { id: 'move-group-down', label: `Move group down${GLYPHS.ellipsis}`, description: 'choose a group to reorder', section: 'Groups' },
  ];
  return {
    kind: 'hosts',
    title: 'Hosts',
    hint: 'Manage hosts, connections, and groups',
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
  const items = hosts.map(hostItem);
  return {
    kind: 'host-pick',
    title,
    hint: 'Choose a host',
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
    hint: 'Choose a group',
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
    hint: 'Choose the destination group',
    items,
    index: 0,
    multiple: false,
    selected: [],
    host: hostName,
  };
}
