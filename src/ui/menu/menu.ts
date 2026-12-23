import { groupOrder, hostGroup, UNGROUPED } from '../../core/group.js';
import type { HostView } from '../../core/types.js';
import {
  branchTurns,
  titleFromPrompt,
  type ContextTurn,
  type SessionSummary,
} from '../../schema/session.js';
import { EFFORT_SETTINGS, type EffortSetting } from '../../llm/effort.js';
import { APPROVAL_MODE_ORDER, type ApprovalMode } from '../../safety/modes.js';
import {
  GLYPHS,
  KEY_LABELS,
  OVERLAY,
  OVERLAY_CHROME_COLUMNS,
  overlayContentWidth,
} from '../design.js';
import { dialogActionsWidth } from '../dialogActions.js';
import { formatStatus } from '../format.js';
import { KEY_BINDINGS } from '../input/bindings.js';
import {
  PICK_LABELS,
  groupActions,
  hostActions,
  type PickAction,
} from '../hosts/hostActions.js';
import { listColumns } from './listModel.js';
import { PALETTE_COMMANDS } from './palette.js';
import type { MenuItem, MenuKind, MenuState } from './types.js';
import { themes } from '../theme.js';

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

/** One runbook row; the variables are shown by the follow-up input step. */
/** One installed opsh package for /packages and /context. */
export interface PackageChoice {
  name: string;
  version: string;
  source: string;
  scope: 'user' | 'project';
  description?: string;
  resources: { skills: number; commands: number; runbooks: number; themes: number };
}

/** One configured MCP server and its discovered tools for /mcp. */
export interface McpChoice {
  name: string;
  source: 'user' | 'project';
  transport: 'stdio' | 'http';
  enabled: boolean;
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  toolCount: number;
  tools: Array<{ name: string; description: string; readOnly: boolean }>;
  description?: string;
  error?: string;
}

export interface RunbookChoice {
  id: string;
  name: string;
  variables: Array<{
    name: string;
    default?: string;
    required: boolean;
    secret?: boolean;
    source?: 'env' | 'prompt' | 'command';
    env?: string;
    description?: string;
  }>;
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

/** Swatches shown after each label in /themes. */
export const THEME_SWATCHES = 5;

/** The step a nested menu started from. */
export function menuRoot(menu: MenuState): MenuState {
  let root = menu;
  while (root.parent) root = root.parent;
  return root;
}

/**
 * Whether a pointer press dismisses the menu. Floating menus have no backdrop
 * of their own, so either primary or secondary press closes them; modal menus
 * dismiss through their backdrop instead. Middle presses never dismiss.
 */
export function dismissesAnchoredMenu(
  menu: Pick<MenuState, 'anchor'> | undefined,
  button: number,
): boolean {
  return Boolean(menu?.anchor) && (button === 0 || button === 2);
}

/** Nested steps name the menu they started from: `Models › Anthropic`. */
export function menuTitle(menu: MenuState): string {
  const root = menuRoot(menu);
  return root === menu ? menu.title : `${root.title}${GLYPHS.breadcrumb}${menu.title}`;
}

export type MenuActionId = 'toggle' | 'edit' | 'list' | 'rename' | 'delete';

export interface MenuAction {
  id: MenuActionId;
  label: string;
  key: string;
}

/** Contextual actions for the shared footer. Plain menus have none. */
export function menuActions(menu: MenuState): MenuAction[] {
  if (menu.kind === 'sessions') {
    const deletable = menu.items.some((item) => item.id.startsWith('session:'));
    if (deletable) {
      return [
        { id: 'rename', label: 'rename', key: KEY_LABELS.ctrlR },
        { id: 'delete', label: 'delete', key: KEY_LABELS.ctrlD },
      ];
    }
  }
  if (menu.kind === 'runbook' && menu.items.length > 0) {
    return [{ id: 'delete', label: 'delete', key: KEY_LABELS.ctrlD }];
  }
  if (menu.search || menu.listHidden) return [];
  const actions: MenuAction[] = [];
  if (menu.multiple) actions.push({ id: 'toggle', label: 'toggle', key: KEY_LABELS.space });
  if (menu.input) {
    actions.push(
      menu.inputFocused
        ? { id: 'list', label: 'list', key: KEY_LABELS.tab }
        : { id: 'edit', label: 'edit', key: KEY_LABELS.tab },
    );
  }
  return actions;
}

/** Content columns a menu needs, stable while its rows are being filtered. */
export function menuColumns(menu: MenuState): number {
  // Text fields and tabbed reference lists get the full width, so neither
  // resizes as the operator types or switches.
  if (menu.tabs) return overlayContentWidth(OVERLAY.listWidth);
  if (menu.input) return overlayContentWidth(OVERLAY.menuWidth);
  return Math.max(
    menuTitle(menu).length,
    menu.warning?.length ?? 0,
    dialogActionsWidth({
      secondary: menuActions(menu).map((action) => ({
        label: action.label,
        key: action.key,
      })),
    }),
    menuEmptyMessage(menu).length,
    listColumns(menu.items, {
      multiple: menu.multiple,
      metaColumns: menu.kind === 'theme' ? THEME_SWATCHES : 0,
    }),
  );
}

/** Empty-state wording shared by every menu. */
export function menuEmptyMessage(menu: Pick<MenuState, 'kind'>): string {
  switch (menu.kind) {
    case 'model':
    case 'remove-model':
    case 'provider-model':
      return 'No models available';
    case 'provider':
    case 'provider-disconnect':
      return 'No providers available';
    case 'sessions':
      return 'No saved sessions';
    case 'runbook':
      return 'No runbooks available';
    case 'mcp':
      return 'No MCP servers available';
    case 'mcp-server':
      return 'No tools discovered';
    case 'packages':
      return 'No packages loaded';
    case 'host-pick':
      return 'No hosts available';
    case 'group-pick':
    case 'group-target':
    case 'groups':
      return 'No groups available';
    default:
      return 'No actions available';
  }
}

/** Filter searchable menu rows by their visible label. */
export function filterMenuItems(items: readonly MenuItem[], query: string): MenuItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  const matches = items.filter((item) => item.label.toLowerCase().includes(needle));
  return matches.length > 0 ? matches : [{ id: NO_MATCH_MENU_ITEM, label: 'No matches' }];
}

function buildMenu(
  kind: MenuKind,
  title: string,
  items: MenuItem[],
  options: Partial<MenuState> = {},
): MenuState {
  return {
    kind,
    title,
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
    ...options,
  };
}

/** A menu whose field filters its rows. */
function buildSearchMenu(
  kind: MenuKind,
  title: string,
  items: MenuItem[],
  placeholder: string,
): MenuState {
  return buildMenu(kind, title, items, {
    input: { label: 'Search', value: '', placeholder },
    inputFocused: true,
    search: true,
    allItems: items,
  });
}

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

/** Host row shared by target and host-pick menus. */
function hostItem(view: HostView): MenuItem {
  return { id: view.host.name, label: view.host.name, status: view.status };
}

/** Picker rows shared by model lists. */
function modelItem(model: ModelChoice, currentId: string | undefined): MenuItem {
  return { id: model.id, label: model.label, selected: model.id === currentId };
}

export function buildPaletteMenu(
  tab: string = 'commands',
  extraCommands: readonly { command: string; description: string }[] = [],
): MenuState {
  const rows =
    tab === 'keys'
      ? KEY_BINDINGS.map((entry) => ({ label: entry.keys, description: entry.description }))
      : [...PALETTE_COMMANDS, ...extraCommands].map((entry) => ({
          label: entry.command,
          description: entry.description,
        }));
  return buildMenu(
    'palette',
    'Command palette',
    rows.map((row) => ({ id: row.label, ...row })),
    {
      tabs: [
        { id: 'commands', label: 'Commands' },
        { id: 'keys', label: 'Keys' },
      ],
    },
  );
}

export function buildThemeMenu(currentId: string): MenuState {
  return buildMenu(
    'theme',
    'Themes',
    themes().map((entry) => ({
      id: entry.id,
      label: entry.label,
      selected: entry.id === currentId,
    })),
  );
}

export function buildModelMenu(
  models: readonly ModelChoice[],
  currentId: string | undefined,
  hasProviders = false,
  hasConfigured = false,
  hasDisconnectable = false,
): MenuState {
  const items: MenuItem[] = models.map((model) => ({
    ...modelItem(model, currentId),
    ...(model.provider ? { providerId: model.provider } : {}),
    ...(model.section ? { section: model.section } : {}),
  }));
  const customEnd = items.reduce(
    (last, item, index) => (item.section === CUSTOM_MODEL_SECTION ? index : last),
    -1,
  );
  if (hasConfigured) {
    items.splice(customEnd + 1, 0, {
      id: REMOVE_CONFIGURED_MENU_ITEM,
      label: `Remove model${GLYPHS.ellipsis}`,
      section: CUSTOM_MODEL_SECTION,
    });
  }
  if (hasProviders) {
    items.push({
      id: PROVIDERS_MENU_ITEM,
      label: `Connect provider${GLYPHS.ellipsis}`,
      section: 'Providers',
    });
  }
  if (hasDisconnectable) {
    items.push({
      id: DISCONNECT_PROVIDER_MENU_ITEM,
      label: `Disconnect provider${GLYPHS.ellipsis}`,
      section: 'Providers',
    });
  }
  return buildSearchMenu('model', 'Models', items, 'model name');
}

export function buildRemoveConfiguredModelMenu(
  models: readonly ModelChoice[],
  currentId: string | undefined,
): MenuState {
  return buildSearchMenu(
    'remove-model',
    'Remove model',
    models.map((model) => modelItem(model, currentId)),
    'model name',
  );
}

function providerItems(providers: readonly ProviderChoice[]): MenuItem[] {
  return providers.map((provider) => ({ id: provider.id, label: provider.name }));
}

export function buildProviderMenu(providers: readonly ProviderChoice[]): MenuState {
  return buildSearchMenu(
    'provider',
    'Connect provider',
    providerItems(providers),
    'provider name',
  );
}

export function buildDisconnectProviderMenu(providers: readonly ProviderChoice[]): MenuState {
  return buildSearchMenu(
    'provider-disconnect',
    'Disconnect provider',
    providerItems(providers),
    'provider name',
  );
}

export function buildProviderModelMenu(
  provider: ProviderChoice,
  currentId: string | undefined,
): MenuState {
  const items = provider.models.map((model) => modelItem(model, currentId));
  if (provider.canSetKey) {
    items.push({ id: SET_KEY_MENU_ITEM, label: `Set API key${GLYPHS.ellipsis}` });
  }
  if (provider.canDisconnect) {
    items.push({ id: DISCONNECT_MENU_ITEM, label: `Disconnect provider${GLYPHS.ellipsis}` });
  }
  return buildSearchMenu('provider-model', provider.name, items, 'model name');
}

export function buildEffortMenu(current: EffortSetting): MenuState {
  return buildMenu(
    'effort',
    'Effort',
    EFFORT_SETTINGS.map((level) => ({ id: level, label: level, selected: level === current })),
  );
}

/** One-line mode summaries that stay readable at 80 columns. */
const MODE_SUMMARY: Record<ApprovalMode, string> = {
  plan: 'Read-only; blocks every change',
  build: 'Asks before every change',
};

export function buildPolicyMenu(current: ApprovalMode, locked: boolean): MenuState {
  return buildMenu(
    'policy',
    'Approval mode',
    APPROVAL_MODE_ORDER.map((mode) => ({
      id: mode,
      label: formatStatus(mode),
      description: MODE_SUMMARY[mode],
      selected: mode === current,
    })),
    locked ? { warning: 'Locked by config; edit approval.profile' } : {},
  );
}

function sessionDescription(session: SessionSummary): string {
  const when = session.updatedAt.slice(0, 16).replace('T', ' ');
  const turns = session.turns === 1 ? '1 turn' : `${session.turns} turns`;
  return `${when}${GLYPHS.separator}${turns}`;
}

export function buildSessionsMenu(
  sessions: readonly SessionSummary[],
  currentId?: string,
): MenuState {
  return buildMenu(
    'sessions',
    'Sessions',
    sessions.map((session) => ({
      id: `session:${session.id}`,
      label: session.title || 'Untitled session',
      description: sessionDescription(session),
      selected: session.id === currentId,
    })),
  );
}

export function buildTreeMenu(
  turns: readonly ContextTurn[],
  leafId?: string,
): MenuState {
  const position = new Map<string, number>();
  turns.forEach((turn, index) => {
    if (turn.id) position.set(turn.id, index + 1);
  });
  const branch = branchTurns(turns, leafId).filter(
    (turn): turn is ContextTurn & { id: string } => turn.id !== undefined,
  );
  const onBranch = new Set(branch.map((turn) => turn.id));
  const other = turns.filter(
    (turn): turn is ContextTurn & { id: string } =>
      turn.id !== undefined && !onBranch.has(turn.id),
  );
  const item = (turn: ContextTurn & { id: string }, section?: string): MenuItem => ({
    id: `turn:${turn.id}`,
    label: `${position.get(turn.id) ?? '?'}. ${
      turn.label ?? titleFromPrompt(turn.prompt, 60)
    }`,
    ...(section ? { section } : {}),
    selected: turn.id === leafId,
  });
  const hasOther = other.length > 0;
  // Keep the active root-to-leaf path together and place every sibling branch
  // after it. Chronological interleaving would repeat the section heading.
  const items = [
    ...branch.map((turn) => item(turn, hasOther ? 'Current branch' : undefined)),
    ...other.map((turn) => item(turn, 'Other turns')),
  ];
  return buildMenu('tree', 'Session tree', items, {
    ...(items.length > 1
      ? { warning: 'Selecting another turn moves this tab to that branch.' }
      : {}),
  });
}

export function buildTurnActionsMenu(isCurrent: boolean, canSaveRunbook: boolean): MenuState {
  return buildMenu('turn-actions', 'Turn', [
    { id: 'copy-prompt', label: 'Copy prompt' },
    ...(canSaveRunbook ? [{ id: 'save-runbook', label: 'Save as runbook' }] : []),
    ...(isCurrent ? [] : [{ id: 'switch-turn', label: 'Switch to this turn' }]),
    { id: 'fork-turn', label: 'Fork from this turn' },
  ]);
}

export function buildRunbookSaveMenu(): MenuState {
  return buildMenu('runbook-save', 'Save as runbook', [
    {
      id: 'user',
      label: 'User runbooks',
      description: '~/.config/opsh/runbooks/',
    },
    {
      id: 'project',
      label: 'Project runbooks',
      description: '.opsh/runbooks/',
    },
  ]);
}

export function buildLabelTurnMenu(label: string): MenuState {
  return buildMenu('label-turn', 'Label branch', [], {
    listHidden: true,
    input: { label: 'Label', value: label, placeholder: 'branch label (empty clears)' },
    inputFocused: true,
  });
}

/** Right-click menu for one session tab. */
export function buildTabActionsMenu(title: string): MenuState {
  return buildMenu('tab-actions', tabMenuTitle(title), [
    { id: 'new-session', label: 'New session' },
    { id: 'rename-session', label: 'Rename' },
    { id: 'copy-session-id', label: 'Copy session ID' },
    { id: 'delete-session', label: 'Delete session' },
    { id: 'close-session', label: 'Close' },
  ]);
}

/** Long tab titles must not decide a context menu's width; the frame truncates. */
const TAB_MENU_TITLE_COLUMNS = OVERLAY.menuMinWidth - OVERLAY_CHROME_COLUMNS;

function tabMenuTitle(title: string): string {
  const clean = title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Session';
  return clean.length <= TAB_MENU_TITLE_COLUMNS
    ? clean
    : `${clean.slice(0, TAB_MENU_TITLE_COLUMNS - 1)}${GLYPHS.ellipsis}`;
}

export function buildRenameSessionMenu(title: string): MenuState {
  return buildMenu('rename-session', 'Rename session', [], {
    listHidden: true,
    input: { label: 'Name', value: title, placeholder: 'session name' },
    inputFocused: true,
  });
}

export function buildTargetMenu(
  expression: string,
  targetHosts: readonly string[],
  hosts: readonly HostView[],
): MenuState {
  const tags = unique(hosts.flatMap((view) => view.host.tags));
  const groups = unique(
    hosts.flatMap((view) => (view.host.group ? [view.host.group] : [])),
  );
  const items: MenuItem[] = [
    { id: 'all', label: 'all' },
    ...hosts.map(hostItem),
    ...tags.map((tag) => ({ id: `tag:${tag}`, label: `tag:${tag}` })),
    ...groups.map((group) => ({ id: `group:${group}`, label: `group:${group}` })),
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
  return buildMenu('target', 'Target', resolvedItems, {
    multiple: true,
    selected,
    input: {
      label: 'Expression',
      value: complex ? expression : '',
      placeholder: 'tag:web AND NOT tag:staging',
    },
    inputFocused: complex,
  });
}

export function buildRunMenu(): MenuState {
  return buildMenu('run', 'Run command', [], {
    listHidden: true,
    input: { label: 'Command', value: '', placeholder: '[--sudo] [--timeout 30] df -h' },
    inputFocused: true,
  });
}

export function buildPackagesMenu(
  packages: readonly PackageChoice[],
  warning?: string,
): MenuState {
  return buildMenu(
    'packages',
    'Packages',
    packages.map((pkg) => ({
      id: `package:${pkg.scope}:${pkg.source}`,
      label: `${pkg.name}@${pkg.version}`,
      description: `${pkg.scope} · ${pkg.source}`,
    })),
    warning ? { warning } : {},
  );
}

export function buildMcpMenu(
  servers: readonly McpChoice[],
  warning?: string,
): MenuState {
  return buildMenu(
    'mcp',
    'MCP servers',
    servers.map((server) => {
      const state = server.enabled ? server.state : 'disabled';
      const tools = server.state === 'connected' ? ` · ${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}` : '';
      return {
        id: `server:${server.name}`,
        label: server.name,
        description: `${server.source} · ${server.transport} · ${state}${tools}`,
      };
    }),
    warning ? { warning } : {},
  );
}

export function buildMcpServerMenu(server: McpChoice): MenuState {
  const state = server.enabled ? server.state : 'disabled';
  const tools =
    server.state === 'connected'
      ? ` · ${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`
      : '';
  const meta = `${server.source} · ${server.transport} · ${state}${tools}${server.description ? ` · ${server.description}` : ''}`;
  const items: MenuItem[] = server.tools.map((tool) => ({
    id: `tool:${tool.name}`,
    label: tool.name,
    description: tool.readOnly
      ? `read-only${tool.description ? ` · ${tool.description}` : ''}`
      : `asks${tool.description ? ` · ${tool.description}` : ''}`,
    section: meta,
  }));
  const warning = server.error
    ? server.error
    : !server.enabled
      ? 'Disabled in MCP configuration'
      : server.state === 'connected' && items.length === 0
        ? 'No tools discovered'
        : undefined;
  return buildMenu('mcp-server', server.name, items, warning ? { warning } : {});
}

export function buildRunbooksMenu(runbooks: readonly RunbookChoice[]): MenuState {
  return buildMenu(
    'runbook',
    'Runbooks',
    runbooks.map((runbook) => ({
      id: runbook.id,
      label: runbook.name,
    })),
  );
}

function secretSourceLabel(variable: RunbookChoice['variables'][number]): string {
  if (variable.source === 'env') return `env ${variable.env ?? ''}`.trim();
  if (variable.source === 'command') return 'local command';
  if (variable.source === 'prompt') return 'hidden prompt';
  return 'secret';
}

/** One free-form field for `name=value` overrides, with defaults in the hint. */
export function buildRunbookVariablesMenu(runbook: RunbookChoice): MenuState {
  const visible = runbook.variables.filter((variable) => variable.secret !== true);
  const secrets = runbook.variables.filter((variable) => variable.secret === true);
  const hint = visible
    .map((variable) =>
      variable.default !== undefined
        ? `${variable.name}=${variable.default}`
        : `${variable.name}=…`,
    )
    .join(' ');
  const required = visible.filter(
    (variable) => variable.required && variable.default === undefined,
  );
  const notes = [
    ...(required.length > 0
      ? [`Required: ${required.map((variable) => variable.name).join(', ')}`]
      : []),
    ...(secrets.length > 0
      ? [
          `Secrets: ${secrets
            .map((variable) => `${variable.name} (${secretSourceLabel(variable)})`)
            .join(', ')}`,
        ]
      : []),
  ];
  return buildMenu('runbook-vars', runbook.name, [], {
    listHidden: true,
    ...(notes.length > 0 ? { warning: notes.join(' · ') } : {}),
    input: {
      label: 'Variables',
      value: '',
      placeholder: hint || 'name=value',
    },
    inputFocused: true,
  });
}

const pickItem = (id: PickAction): MenuItem => ({
  id,
  label: `${PICK_LABELS[id]}${GLYPHS.ellipsis}`,
});

export function buildHostsMenu(): MenuState {
  const section = (name: string, items: MenuItem[]): MenuItem[] =>
    items.map((item) => ({ ...item, section: name }));
  return buildMenu('hosts', 'Hosts', [
    ...section('Hosts', [
      { id: 'add', label: 'Add host' },
      pickItem('edit-host'),
      pickItem('delete-host'),
    ]),
    ...section('Connection', [
      pickItem('connect'),
      pickItem('disconnect'),
      pickItem('reconnect'),
    ]),
    ...section('Groups', [
      { id: 'create-group', label: 'New group' },
      pickItem('rename-group'),
      pickItem('delete-group'),
      pickItem('move-host'),
      pickItem('move-group-up'),
      pickItem('move-group-down'),
    ]),
  ]);
}

export function buildHostPickMenu(action: PickAction, hosts: readonly HostView[]): MenuState {
  const multiple = action === 'connect' || action === 'disconnect';
  return buildMenu(
    'host-pick',
    PICK_LABELS[action],
    [...(multiple ? [{ id: 'all', label: 'all' }] : []), ...hosts.map(hostItem)],
    { multiple },
  );
}

function groupNames(hosts: readonly HostView[], groups: readonly string[]): string[] {
  return groupOrder(
    hosts.map((view) => view.host),
    groups,
  );
}

function namedGroupItems(hosts: readonly HostView[], groups: readonly string[]): MenuItem[] {
  return groupNames(hosts, groups)
    .filter((group) => group !== UNGROUPED)
    .map((group) => ({ id: group, label: group }));
}

export function buildGroupPickMenu(
  action: PickAction,
  hosts: readonly HostView[],
  groups: readonly string[],
): MenuState {
  return buildMenu('group-pick', PICK_LABELS[action], namedGroupItems(hosts, groups));
}

export function buildGroupTargetMenu(
  hostName: string,
  hosts: readonly HostView[],
  groups: readonly string[],
): MenuState {
  const names = groupNames(hosts, groups);
  const view = hosts.find((entry) => entry.host.name === hostName);
  const current = view ? hostGroup(view.host) : undefined;
  const items = (names.includes(UNGROUPED) ? names : [...names, UNGROUPED]).map((group) => ({
    id: group,
    label: group,
    selected: group === current,
  }));
  return buildMenu('group-target', `Move ${hostName}`, items, { index: 0 });
}

/** Right-click menu for one host. */
export function buildHostActionsMenu(view: HostView, targeted: boolean): MenuState {
  return buildMenu('host-actions', view.host.name, hostActions(view.status, targeted));
}

/** Group list opened with `g`; choosing one opens its actions. */
export function buildGroupsMenu(
  hosts: readonly HostView[],
  groups: readonly string[],
): MenuState {
  return buildMenu('groups', 'Groups', namedGroupItems(hosts, groups));
}

/** Right-click menu for a group heading or an empty group row. */
export function buildGroupActionsMenu(
  group: string,
  hosts: readonly HostView[],
  groups: readonly string[],
): MenuState {
  return buildMenu('group-actions', group, groupActions(group, groupNames(hosts, groups)));
}

/** Right-click menu for empty sidebar space. */
export function buildSidebarActionsMenu(): MenuState {
  return buildMenu('sidebar-actions', 'Hosts', [
    { id: 'add', label: 'Add host' },
    { id: 'create-group', label: 'New group' },
  ]);
}
