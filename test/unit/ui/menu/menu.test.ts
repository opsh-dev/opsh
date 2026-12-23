import { describe, expect, it, vi } from 'vitest';
import type { HostView } from '../../../../src/core/types.js';
import {
  buildEffortMenu,
  buildGroupActionsMenu,
  buildPaletteMenu,
  buildHostActionsMenu,
  buildHostPickMenu,
  buildHostsMenu,
  buildModelMenu,
  buildMcpMenu,
  buildMcpServerMenu,
  buildPackagesMenu,
  buildPolicyMenu,
  buildProviderMenu,
  buildProviderModelMenu,
  buildRunMenu,
  buildRunbookVariablesMenu,
  buildRunbooksMenu,
  buildSessionsMenu,
  buildRenameSessionMenu,
  buildTabActionsMenu,
  buildTreeMenu,
  buildTurnActionsMenu,
  buildTargetMenu,
  DISCONNECT_PROVIDER_MENU_ITEM,
  dismissesAnchoredMenu,
  filterMenuItems,
  menuColumns,
  menuEmptyMessage,
  menuActions,
  menuTitle,
  NO_MATCH_MENU_ITEM,
  PROVIDERS_MENU_ITEM,
  REMOVE_CONFIGURED_MENU_ITEM,
  SET_KEY_MENU_ITEM,
  type ModelChoice,
  type ProviderChoice,
} from '../../../../src/ui/menu/menu.js';
import { MenuController } from '../../../../src/ui/menu/menuController.js';
import { OVERLAY, menuWidth } from '../../../../src/ui/design.js';
import { PALETTE_COMMANDS } from '../../../../src/ui/menu/palette.js';
import { themes } from '../../../../src/ui/theme.js';
import { UIStore } from '../../../../src/ui/store.js';
import { hosts } from '../../../support/fixtures.js';
import type { ContextTurn } from '../../../../src/agent/context.js';

const views: HostView[] = hosts.map((host) => ({
  host,
  status: host.name === 'bastion' ? 'connected' : 'disconnected',
  attempt: 0,
}));

describe('minimal menu chrome', () => {
  it('names the root only for nested steps', () => {
    const root = buildHostsMenu();
    expect(menuTitle(root)).toBe('Hosts');
    const pick = { ...buildHostPickMenu('move-host', views), parent: root };
    expect(menuTitle({ ...buildEffortMenu('low'), title: 'Move web-01', parent: pick })).toBe(
      'Hosts › Move web-01',
    );
  });

  it('keeps the current value out of titles', () => {
    expect(buildEffortMenu('high').title).toBe('Effort');
    expect(buildPolicyMenu('build', false).title).toBe('Approval mode');
  });

  it('only shows a warning when the policy is locked', () => {
    expect(buildPolicyMenu('build', false).warning).toBeUndefined();
    expect(buildPolicyMenu('plan', true).warning).toContain('Locked');
  });

  it('adds custom commands to the command palette', () => {
    const menu = buildPaletteMenu('commands', [
      { command: '/nginx-review', description: 'Review nginx · <service>' },
    ]);
    expect(menu.items.some((item) => item.id === '/nginx-review')).toBe(true);
    expect(menu.items.find((item) => item.id === '/nginx-review')?.description).toBe(
      'Review nginx · <service>',
    );
  });

  it('offers switch and fork actions for a non-current turn', () => {
    expect(buildTurnActionsMenu(false, true).items.map((item) => item.label)).toEqual([
      'Copy prompt',
      'Save as runbook',
      'Switch to this turn',
      'Fork from this turn',
    ]);
    expect(buildTurnActionsMenu(true, true).items.map((item) => item.label)).toEqual([
      'Copy prompt',
      'Save as runbook',
      'Fork from this turn',
    ]);
  });

  it('hides the runbook action for a turn with nothing to save', () => {
    expect(buildTurnActionsMenu(false, false).items.map((item) => item.id)).toEqual([
      'copy-prompt',
      'switch-turn',
      'fork-turn',
    ]);
  });

  it('keeps an interleaved current path together in the session tree', () => {
    const turns: ContextTurn[] = [
      { id: 't1', parentId: null, prompt: 'root', summary: '', status: 'completed', actions: [], at: '2026-11-26T10:00:00.000Z' },
      { id: 't2', parentId: 't1', prompt: 'other', summary: '', status: 'completed', actions: [], at: '2026-11-26T10:01:00.000Z' },
      { id: 't3', parentId: 't1', prompt: 'current', summary: '', status: 'completed', actions: [], at: '2026-11-26T10:02:00.000Z' },
    ];
    const menu = buildTreeMenu(turns, 't3');
    expect(menu.items.map((item) => item.label)).toEqual([
      '1. root',
      '3. current',
      '2. other',
    ]);
    expect(menu.items.map((item) => item.section)).toEqual([
      'Current branch',
      'Current branch',
      'Other turns',
    ]);
    expect(menu.items[1]?.selected).toBe(true);
  });

  it('shows the current branch and sibling turns in the session tree', () => {
    const turns: ContextTurn[] = [
      { id: 't1', parentId: null, prompt: 'root', summary: '', status: 'completed', actions: [], at: '2026-11-26T10:00:00.000Z' },
      { id: 't2', parentId: 't1', label: 'fix nginx', prompt: 'left', summary: '', status: 'completed', actions: [], at: '2026-11-26T10:01:00.000Z' },
      { id: 't3', parentId: 't1', prompt: 'right', summary: '', status: 'completed', actions: [], at: '2026-11-26T10:02:00.000Z' },
    ];
    const menu = buildTreeMenu(turns, 't2');
    expect(menu.items.map((item) => item.section)).toEqual([
      'Current branch',
      'Current branch',
      'Other turns',
    ]);
    expect(menu.items[1]?.selected).toBe(true);
    expect(menu.items[1]?.label).toBe('2. fix nginx');
    expect(menu.warning).toContain('branch');
  });

  it('lists sessions with the new-session row first and the current one marked', () => {
    const menu = buildSessionsMenu(
      [
        {
          id: 'ses_aaaaaaaa_1',
          title: 'Fix nginx',
          createdAt: '2026-11-26T09:00:00.000Z',
          updatedAt: '2026-11-26T10:00:00.000Z',
          turns: 3,
        },
        {
          id: 'ses_bbbbbbbb_2',
          title: 'Rotate keys',
          createdAt: '2026-11-25T09:00:00.000Z',
          updatedAt: '2026-11-25T10:00:00.000Z',
          turns: 1,
        },
      ],
      'ses_bbbbbbbb_2',
    );

    expect(menu.items[0]?.label).toBe('Fix nginx');
    expect(menu.index).toBe(1);
    expect(menu.items[1]?.label).toBe('Rotate keys');
    expect(menu.items[0]?.description).toContain('3 turns');
    expect(menu.items[0]?.selected).toBe(false);
    expect(menu.items[1]?.selected).toBe(true);
    expect(menu.items.some((item) => item.id === 'new')).toBe(false);
    expect(menuActions(menu).map((action) => action.label)).toEqual(['rename', 'delete']);
  });

  it('offers tab context actions in order', () => {
    expect(buildTabActionsMenu('Fix nginx').items.map((item) => item.label)).toEqual([
      'New session',
      'Rename',
      'Copy session ID',
      'Delete session',
      'Close',
    ]);
    expect(buildRenameSessionMenu('Fix nginx').input?.value).toBe('Fix nginx');
  });

  it('keeps a long tab title from widening the context menu', () => {
    const short = buildTabActionsMenu('Fix nginx');
    const long = buildTabActionsMenu(
      'Investigate why the nginx worker pool keeps exhausting file descriptors on node1',
    );
    expect(long.title.endsWith('…')).toBe(true);
    expect(long.title.length).toBeLessThanOrEqual(OVERLAY.menuMinWidth - 4);
    expect(menuWidth(120, menuColumns(long))).toBe(menuWidth(120, menuColumns(short)));
  });

  it('lists runbooks and exposes variable defaults', () => {
    const runbooks = [
      {
        id: 'restart',
        name: 'Restart nginx',
        variables: [
          { name: 'service', default: 'nginx', required: false },
          { name: 'env', required: true },
        ],
      },
    ];
    const menu = buildRunbooksMenu(runbooks);
    expect(menu.items[0]).toMatchObject({ id: 'restart', label: 'Restart nginx' });
    expect(menu.items[0]?.description).toBeUndefined();
    const variables = buildRunbookVariablesMenu(runbooks[0]!);
    expect(variables.warning).toContain('env');
    expect(variables.input?.placeholder).toContain('service=nginx');
    const withSecret = buildRunbookVariablesMenu({
      id: 'deploy',
      name: 'Deploy',
      variables: [
        { name: 'service', default: 'nginx', required: false },
        {
          name: 'db_password',
          required: true,
          secret: true,
          source: 'env',
          env: 'OPSH_DB_PASSWORD',
        },
        { name: 'api_token', required: true, secret: true, source: 'prompt' },
      ],
    });
    expect(withSecret.warning).toContain('db_password (env OPSH_DB_PASSWORD)');
    expect(withSecret.warning).toContain('api_token (hidden prompt)');
    expect(withSecret.input?.placeholder).toContain('service=nginx');
    expect(withSecret.input?.placeholder).not.toContain('db_password');
    expect(menuEmptyMessage({ kind: 'runbook' })).toBe('No runbooks available');
  });

  it('hints deletion when any session is listed', () => {
    const current = {
      id: 'ses_current_1',
      title: 'Current',
      createdAt: '2026-11-26T09:00:00.000Z',
      updatedAt: '2026-11-26T10:00:00.000Z',
      turns: 1,
    };
    expect(menuActions(buildSessionsMenu([current], current.id))).toEqual([
      expect.objectContaining({ label: 'rename' }),
      expect.objectContaining({ label: 'delete' }),
    ]);
    expect(menuActions(buildSessionsMenu([], undefined))).toEqual([]);
    expect(
      menuActions(
        buildSessionsMenu(
          [current, { ...current, id: 'ses_other_2', title: 'Other' }],
          current.id,
        ),
      ).map((action) => action.label),
    ).toEqual(['rename', 'delete']);
  });

  it('describes policy rows but not self-explanatory ones', () => {
    expect(buildPolicyMenu('build', false).items.every((item) => item.description)).toBe(true);
    for (const menu of [
      buildEffortMenu('low'),
      buildHostsMenu(),
      buildTargetMenu('all', [], views),
      buildHostPickMenu('edit-host', views),
    ]) {
      expect(menu.items.some((item) => item.description)).toBe(false);
    }
  });

  it('only adds actions for unconventional keys', () => {
    expect(menuActions(buildEffortMenu('low'))).toEqual([]);
    expect(menuActions(buildRunMenu())).toEqual([]);
    expect(menuActions(buildHostPickMenu('connect', views)).map((action) => action.label)).toEqual([
      'toggle',
    ]);
    expect(menuActions(buildTargetMenu('', [], views)).map((action) => action.label)).toEqual([
      'toggle',
      'edit',
    ]);
  });

  it('fits the width to the content', () => {
    const effort = menuWidth(120, menuColumns(buildEffortMenu('low')));
    expect(effort).toBe(OVERLAY.menuMinWidth);
    const policy = menuWidth(120, menuColumns(buildPolicyMenu('build', false)));
    expect(policy).toBeGreaterThan(effort);
    expect(policy).toBeLessThanOrEqual(OVERLAY.menuWidth);
    expect(menuWidth(30, menuColumns(buildPolicyMenu('build', false)))).toBeLessThanOrEqual(30);
  });
});

describe('context menus', () => {
  const ids = (menu: { items: Array<{ id: string }> }) => menu.items.map((item) => item.id);

  it('offers only connection actions that apply', () => {
    const host = views[0]!.host;
    const menu = (status: HostView['status']) =>
      ids(buildHostActionsMenu({ host, status, attempt: 0 }, false));
    expect(menu('disconnected')).toEqual(['connect', 'target', 'edit-host', 'delete-host']);
    expect(menu('auth-failed')[0]).toBe('connect');
    expect(menu('connected')).toEqual([
      'disconnect',
      'reconnect',
      'target',
      'edit-host',
      'delete-host',
    ]);
  });

  it('labels the target action from the current target set', () => {
    const label = (targeted: boolean) =>
      buildHostActionsMenu(views[0]!, targeted).items.find((item) => item.id === 'target')?.label;
    expect(label(true)).toBe('Untarget');
    expect(label(false)).toBe('Target');
  });

  it('drops group moves at the edges and edits of the ungrouped bucket', () => {
    const groups = ['a', 'b', 'c'];
    expect(ids(buildGroupActionsMenu('a', [], groups))).not.toContain('move-group-up');
    expect(ids(buildGroupActionsMenu('c', [], groups))).not.toContain('move-group-down');
    expect(ids(buildGroupActionsMenu('b', [], groups))).toEqual([
      'add',
      'rename-group',
      'move-group-up',
      'move-group-down',
      'delete-group',
    ]);
    expect(ids(buildGroupActionsMenu('ungrouped', [], groups))).toEqual(['add']);
  });
});

describe('command menu builders', () => {
  it('lists hosts, tags, groups, and all for targets', () => {
    const menu = buildTargetMenu('tag:web', ['web-01', 'web-02', 'web-staging'], views);
    expect(menu.kind).toBe('target');
    expect(menu.multiple).toBe(true);
    expect(menu.items[0]).toMatchObject({ id: 'all', selected: false });
    expect(menu.items.map((item) => item.id)).toEqual(
      expect.arrayContaining(['web-01', 'tag:web', 'group:eu-west']),
    );
    expect(menu.selected).toEqual(['tag:web']);
    expect(menu.inputFocused).toBe(false);
  });

  it('keeps a complex target expression in the input', () => {
    const menu = buildTargetMenu(
      'tag:web AND NOT tag:staging',
      ['web-01', 'web-02'],
      views,
    );
    expect(menu.input?.value).toBe('tag:web AND NOT tag:staging');
    expect(menu.inputFocused).toBe(true);
  });

  it('does not lose expressions that are not simple menu terms', () => {
    const menu = buildTargetMenu('name:web-*', ['web-01', 'web-02'], views);
    expect(menu.input?.value).toBe('name:web-*');
    expect(menu.inputFocused).toBe(true);
  });

  it('treats the sidebar manual target as the selected host list', () => {
    const menu = buildTargetMenu('manual', ['web-01', 'web-02'], views);
    expect(menu.selected).toEqual(['web-01', 'web-02']);
    expect(menu.input?.value).toBe('');
    expect(menu.inputFocused).toBe(false);
  });

  it('uses picker-specific empty-state wording', () => {
    expect(menuEmptyMessage({ kind: 'host-pick' })).toBe('No hosts available');
    expect(menuEmptyMessage({ kind: 'group-pick' })).toBe('No groups available');
    expect(menuEmptyMessage({ kind: 'provider' })).toBe('No providers available');
  });

  it('renders /run as an input-only menu', () => {
    const menu = buildRunMenu();
    expect(menu.listHidden).toBe(true);
    expect(menu.items).toHaveLength(0);
    expect(menu.inputFocused).toBe(true);
  });

  it('offers all and hosts for connect and disconnect', () => {
    const menu = buildHostPickMenu('connect', views);
    expect(menu.multiple).toBe(true);
    expect(menu.items.map((item) => item.id)).toEqual([
      'all',
      ...views.map((view) => view.host.name),
    ]);
    expect(menu.selected).toEqual([]);
  });

  it('offers one host for reconnect', () => {
    const menu = buildHostPickMenu('reconnect', views);
    expect(menu.multiple).toBe(false);
    expect(menu.items.every((item) => item.id !== 'all')).toBe(true);
  });

  it('marks the active policy and effort', () => {
    const policy = buildPolicyMenu('build', false);
    expect(policy.items.map((item) => item.id)).toEqual(['plan', 'build']);
    expect(policy.items.map((item) => item.label)).toEqual(['Plan', 'Build']);
    expect(policy.items.find((item) => item.selected)?.id).toBe('build');
    const effort = buildEffortMenu('high');
    expect(effort.items.find((item) => item.selected)?.id).toBe('high');
  });

  it('marks the active model', () => {
    const menu = buildModelMenu(
      [
        { id: 'local', label: 'local', description: 'local model' },
        { id: 'cloud', label: 'cloud', description: 'cloud model' },
      ],
      'cloud',
    );
    expect(menu.items.find((item) => item.selected)?.id).toBe('cloud');
  });

  it('adds the provider preset entry to the model menu', () => {
    const menu = buildModelMenu(
      [{ id: 'local', label: 'local', description: 'local model' }],
      'local',
      true,
    );
    expect(menu.items.at(-1)?.id).toBe(PROVIDERS_MENU_ITEM);
  });

  it('builds provider and provider-model menus', () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [
          { id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' },
        ],
      },
    ];
    const list = buildProviderMenu(providers);
    expect(list.kind).toBe('provider');
    expect(list.inputFocused).toBe(true);
    expect(list.search).toBe(true);
    expect(list.items[0]).toMatchObject({ id: 'anthropic', label: 'Anthropic' });
    const models = buildProviderModelMenu(providers[0]!, 'claude-x');
    expect(models.kind).toBe('provider-model');
    expect(models.inputFocused).toBe(true);
    expect(models.items.find((item) => item.selected)?.id).toBe('claude-x');
    expect(models.items.at(-1)?.id).toBe(SET_KEY_MENU_ITEM);
  });

  it('filters searchable rows by the visible name only', () => {
    const items = [
      { id: 'a', label: 'Anthropic', description: 'Claude models' },
      { id: 'o', label: 'OpenAI', description: 'GPT models' },
    ];
    expect(filterMenuItems(items, 'open').map((item) => item.id)).toEqual(['o']);
    expect(filterMenuItems(items, 'claude')[0]?.id).toBe(NO_MATCH_MENU_ITEM);
    expect(filterMenuItems(items, 'missing')[0]?.id).toBe(NO_MATCH_MENU_ITEM);
    expect(filterMenuItems(items, '').map((item) => item.id)).toEqual(['a', 'o']);
  });

  it('builds /mcp server and tool menus', () => {
    const servers = [
      {
        name: 'docs',
        source: 'user' as const,
        transport: 'stdio' as const,
        enabled: true,
        state: 'connected' as const,
        toolCount: 1,
        tools: [{ name: 'search', description: 'Search docs', readOnly: true }],
        description: 'Docs tools',
      },
      {
        name: 'ops',
        source: 'project' as const,
        transport: 'http' as const,
        enabled: true,
        state: 'error' as const,
        toolCount: 0,
        tools: [],
        error: 'connection refused',
      },
    ];
    const menu = buildMcpMenu(servers, '1 configuration warning');
    expect(menu.warning).toBe('1 configuration warning');
    expect(menu.items.map((item) => item.id)).toEqual(['server:docs', 'server:ops']);
    expect(menu.items[0]?.description).toContain('connected · 1 tool');
    expect(menu.items[1]?.description).toContain('error');

    const detail = buildMcpServerMenu(servers[0]!);
    expect(detail.title).toBe('docs');
    expect(detail.items[0]).toMatchObject({
      label: 'search',
      description: 'read-only · Search docs',
    });
    expect(detail.items[0]?.section).toContain('Docs tools');
    expect(buildMcpServerMenu(servers[1]!).warning).toBe('connection refused');
    expect(menuEmptyMessage({ kind: 'mcp' })).toBe('No MCP servers available');
    expect(menuEmptyMessage({ kind: 'mcp-server' })).toBe('No tools discovered');
  });

  it('builds and opens the /packages menu', () => {
    const packages = [
      {
        name: 'ops-pack',
        version: '2.0.0',
        source: './pkg',
        scope: 'user' as const,
        resources: { skills: 1, commands: 1, runbooks: 1, themes: 1 },
      },
    ];
    const menu = buildPackagesMenu(packages, '1 package warning');
    expect(menu.title).toBe('Packages');
    expect(menu.warning).toBe('1 package warning');
    expect(menu.items[0]).toMatchObject({
      id: 'package:user:./pkg',
      label: 'ops-pack@2.0.0',
      description: 'user · ./pkg',
    });
    const { controller, store } = makeController({ packages });
    controller.open('packages');
    expect(store.getSnapshot().menu?.kind).toBe('packages');
    expect(store.getSnapshot().menu?.items[0]?.label).toBe('ops-pack@2.0.0');
    expect(menuEmptyMessage({ kind: 'packages' })).toBe('No packages loaded');
  });

  it('opens MCP server details from /mcp', () => {
    const { controller, store } = makeController({
      mcpServers: [
        {
          name: 'docs',
          source: 'user',
          transport: 'stdio',
          enabled: true,
          state: 'connected',
          toolCount: 1,
          tools: [{ name: 'search', description: '', readOnly: true }],
        },
      ],
    });
    controller.open('mcp');
    expect(store.getSnapshot().menu?.kind).toBe('mcp');
    controller.choose();
    expect(store.getSnapshot().menu?.kind).toBe('mcp-server');
    expect(store.getSnapshot().menu?.title).toBe('docs');
  });

  it('groups the /hosts actions and drops the separate list item', () => {
    const menu = buildHostsMenu();
    expect(menu.items.some((item) => item.id === 'list')).toBe(false);
    expect(menu.items.map((item) => item.section)).toEqual([
      'Hosts',
      'Hosts',
      'Hosts',
      'Connection',
      'Connection',
      'Connection',
      'Groups',
      'Groups',
      'Groups',
      'Groups',
      'Groups',
      'Groups',
    ]);
  });
});

function makeController(
  options: {
    models?: ModelChoice[];
    removableModels?: ModelChoice[];
    providers?: ProviderChoice[];
    mcpServers?: Parameters<typeof buildMcpMenu>[0];
    mcpIssues?: string[];
    packages?: Parameters<typeof buildPackagesMenu>[0];
    packageIssues?: string[];
    customCommands?: Array<{ command: string; description: string }>;
  } = {},
) {
  const store = new UIStore();
  store.update({
    hosts: views,
    groups: ['eu-west', 'us-east'],
    targetExpression: '',
    targetHosts: [],
  });
  const applyTarget = vi.fn();
  const error = vi.fn();
  const applyTheme = vi.fn();
  const runPrompt = vi.fn();
  const toggleTarget = vi.fn();
  const runDirect = vi.fn(async () => {});
  const connectCommand = vi.fn(async () => {});
  const reconnectCommand = vi.fn(async () => {});
  const openHostForm = vi.fn();
  const requestDeleteHost = vi.fn();
  const openGroupPrompt = vi.fn();
  const requestDeleteGroup = vi.fn();
  const moveHostToGroup = vi.fn();
  const shiftGroup = vi.fn();
  const selectModel = vi.fn(async () => {});
  const ensureProviderKey = vi.fn(async () => true);
  const selectCatalogModel = vi.fn(async () => true);
  const updateProviderKey = vi.fn(async () => true);
  const disconnectProvider = vi.fn(async () => true);
  const removeConfiguredModel = vi.fn(async () => true);
  const newSession = vi.fn();
  const renameSession = vi.fn();
  const copySessionId = vi.fn();
  const requestDeleteSession = vi.fn();
  const closeSessionTab = vi.fn();
  const controller = new MenuController({
    getState: () => store.getSnapshot(),
    update: (patch) => store.update(patch),
    notice: vi.fn(),
    error,
    models: () => options.models ?? [],
    removableModels: () => options.removableModels ?? [],
    providers: () => options.providers ?? [],
    mcpServers: () => options.mcpServers ?? [],
    mcpIssues: () => options.mcpIssues ?? [],
    packages: () => options.packages ?? [],
    packageIssues: () => options.packageIssues ?? [],
    sessions: () => [],
    currentSessionId: () => undefined,
    newSession,
    renameSession,
    copySessionId,
    requestDeleteSession,
    closeSessionTab,
    resumeSession: async () => {},
    applyTarget,
    selectModel,
    ensureProviderKey,
    selectCatalogModel,
    updateProviderKey,
    disconnectProvider,
    removeConfiguredModel,
    setEffort: vi.fn(),
    requestApprovalMode: vi.fn(),
    applyTheme,
    runPrompt,
    customCommands: () => options.customCommands ?? [],
    toggleTarget,
    connectCommand,
    disconnectCommand: vi.fn(async () => {}),
    reconnectCommand,
    runDirect,
    openHostForm,
    requestDeleteHost,
    openGroupPrompt,
    requestDeleteGroup,
    moveHostToGroup,
    shiftGroup,
  });
  return {
    store,
    controller,
    applyTarget,
    applyTheme,
    runPrompt,
    toggleTarget,
    error,
    runDirect,
    connectCommand,
    reconnectCommand,
    openHostForm,
    requestDeleteHost,
    openGroupPrompt,
    requestDeleteGroup,
    moveHostToGroup,
    shiftGroup,
    selectModel,
    ensureProviderKey,
    selectCatalogModel,
    updateProviderKey,
    disconnectProvider,
    removeConfiguredModel,
    newSession,
    renameSession,
    copySessionId,
    requestDeleteSession,
    closeSessionTab,
  };
}

describe('command menu interaction', () => {
  it('sets the menu index absolutely for repeated hover events', () => {
    const { store, controller } = makeController();
    controller.open('hosts');
    controller.setIndex(2);
    controller.setIndex(2);
    controller.setIndex(2);
    expect(store.getSnapshot().menu?.index).toBe(2);
    controller.setIndex(1);
    expect(store.getSnapshot().menu?.index).toBe(1);
  });

  it('keeps all exclusive in multi-select menus', () => {
    const { store, controller } = makeController();
    controller.open('target');
    controller.toggle(); // all
    expect(store.getSnapshot().menu?.selected).toEqual(['all']);

    controller.move(1);
    controller.toggle(); // web-01 clears all
    expect(store.getSnapshot().menu?.selected).toEqual(['web-01']);

    controller.move(-1);
    controller.toggle(); // all clears web-01
    expect(store.getSnapshot().menu?.selected).toEqual(['all']);
  });

  it('applies the checked target terms', () => {
    const { store, controller, applyTarget } = makeController();
    controller.open('target');
    controller.move(1);
    controller.toggle();
    controller.choose();
    expect(applyTarget).toHaveBeenCalledWith('web-01');
    expect(store.getSnapshot().menu).toBeUndefined();
  });

  it('keeps the menu open when nothing is selected', () => {
    const { store, controller, applyTarget, error } = makeController();
    controller.open('target');
    controller.choose();
    expect(applyTarget).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(store.getSnapshot().menu).toBeDefined();
  });

  it('submits the run field and closes the menu', () => {
    const { store, controller, runDirect } = makeController();
    controller.open('run');
    controller.setInput('df -P -h');
    controller.choose();
    expect(runDirect).toHaveBeenCalledWith('df -P -h');
    expect(store.getSnapshot().menu).toBeUndefined();
  });

  it('opens the tab context menu and routes its actions', () => {
    const {
      store,
      controller,
      newSession,
      renameSession,
      copySessionId,
      requestDeleteSession,
      closeSessionTab,
    } = makeController();
    const open = (): void =>
      controller.open('tab-actions', { sessionId: 'ses_test_12345678', sessionTitle: 'Fix' });

    open();
    expect(store.getSnapshot().menu?.items.map((item) => item.label)).toEqual([
      'New session',
      'Rename',
      'Copy session ID',
      'Delete session',
      'Close',
    ]);

    controller.setIndex(1);
    controller.choose();
    expect(store.getSnapshot().menu?.kind).toBe('rename-session');
    expect(store.getSnapshot().menu?.input?.value).toBe('Fix');
    controller.setInput('Renamed');
    controller.choose();
    expect(renameSession).toHaveBeenCalledWith('ses_test_12345678', 'Renamed');
    expect(store.getSnapshot().menu).toBeUndefined();

    open();
    controller.choose();
    expect(newSession).toHaveBeenCalled();

    open();
    controller.setIndex(2);
    controller.choose();
    expect(copySessionId).toHaveBeenCalledWith('ses_test_12345678');

    open();
    controller.setIndex(3);
    controller.choose();
    expect(requestDeleteSession).toHaveBeenCalledWith('ses_test_12345678', 'Fix');

    open();
    controller.setIndex(4);
    controller.choose();
    expect(closeSessionTab).toHaveBeenCalledWith('ses_test_12345678');
  });

  it('applies a typed target expression instead of the checkboxes', () => {
    const { store, controller, applyTarget } = makeController();
    controller.open('target');
    controller.setInput('tag:web AND NOT tag:staging');
    controller.focusInput(true);
    controller.choose();
    expect(applyTarget).toHaveBeenCalledWith('tag:web AND NOT tag:staging');
    expect(store.getSnapshot().menu).toBeUndefined();
  });

  it('reconnects a host through the /hosts menu', () => {
    const { controller, reconnectCommand } = makeController();
    controller.open('hosts');
    controller.move(5); // Reconnect host…
    controller.choose();
    controller.move(1);
    controller.choose();
    expect(reconnectCommand).toHaveBeenCalledWith(views[1]?.host.name);
  });

  it('connects the highlighted host when nothing is checked', () => {
    const { controller, connectCommand } = makeController();
    controller.open('hosts');
    controller.move(3); // Connect hosts…
    controller.choose();
    controller.move(1);
    controller.choose();
    expect(connectCommand).toHaveBeenCalledWith(views[0]?.host.name);
  });

  it('connects a checked multi-host selection', () => {
    const { controller, connectCommand } = makeController();
    controller.open('hosts');
    controller.move(3); // Connect hosts…
    controller.choose();
    controller.move(1);
    controller.toggle();
    controller.move(1);
    controller.toggle();
    controller.choose();
    expect(connectCommand).toHaveBeenCalledWith(
      `${views[0]?.host.name},${views[1]?.host.name}`,
    );
  });

  it('opens the host form from /hosts edit', () => {
    const { store, controller, openHostForm } = makeController();
    controller.open('hosts');
    controller.move(1); // Edit host…
    controller.choose();
    controller.move(1); // second host
    controller.choose();
    expect(openHostForm).toHaveBeenCalledWith('edit', { host: views[1]?.host.name }, true);
    // The root menu stays mounted underneath the form.
    expect(store.getSnapshot().menu?.kind).toBe('hosts');
  });

  it('steps back to the /hosts root before closing', () => {
    const { store, controller } = makeController();
    controller.open('hosts');
    controller.move(1); // Edit host…
    controller.choose();
    expect(store.getSnapshot().menu?.kind).toBe('host-pick');
    controller.back();
    expect(store.getSnapshot().menu?.kind).toBe('hosts');
    controller.back();
    expect(store.getSnapshot().menu).toBeUndefined();
  });

  it('moves a host through the /hosts pickers', () => {
    const { controller, moveHostToGroup } = makeController();
    controller.open('hosts');
    controller.move(9); // Move host to group…
    controller.choose();
    controller.move(1); // second host
    controller.choose();
    controller.choose(); // eu-west
    expect(moveHostToGroup).toHaveBeenCalledWith(views[1]?.host.name, 'eu-west');
  });

  it('renames a group from /hosts', () => {
    const { controller, openGroupPrompt } = makeController();
    controller.open('hosts');
    controller.move(7); // Rename group…
    controller.choose();
    controller.choose(); // first group
    expect(openGroupPrompt).toHaveBeenCalledWith('rename', 'eu-west', true);
  });

  it('filters provider rows and selects the highlighted result', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
      {
        id: 'openai',
        name: 'OpenAI',
        canSetKey: true,
        models: [{ id: 'gpt-x', label: 'GPT X', description: 'gpt-x · key required' }],
      },
    ];
    const { store, controller, selectCatalogModel } = makeController({ providers });
    controller.open('model');
    controller.setInput('open');
    expect(store.getSnapshot().menu?.items.map((item) => item.id)).toEqual(['openai']);
    controller.choose(); // open the filtered provider
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('provider-model'));
    expect(store.getSnapshot().menu?.args?.provider).toBe('openai');
    controller.setInput('gpt');
    expect(store.getSnapshot().menu?.items.map((item) => item.id)).toEqual(['gpt-x']);
    controller.choose();
    await vi.waitFor(() => expect(selectCatalogModel).toHaveBeenCalledWith('openai', 'gpt-x'));
  });

  it('shows a no-match row instead of selecting nothing', () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
    ];
    const { store, controller, selectCatalogModel } = makeController({ providers });
    controller.open('model');
    controller.setInput('nope');
    expect(store.getSnapshot().menu?.items[0]?.id).toBe(NO_MATCH_MENU_ITEM);
    controller.choose();
    expect(selectCatalogModel).not.toHaveBeenCalled();
    expect(store.getSnapshot().menu?.kind).toBe('provider');
  });

  it('creates a group from /hosts', () => {
    const { controller, openGroupPrompt } = makeController();
    controller.open('hosts');
    controller.move(6); // Create group
    controller.choose();
    expect(openGroupPrompt).toHaveBeenCalledWith('create', undefined, true);
  });

  it('opens the provider picker when no models are configured', () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
    ];
    const { store, controller } = makeController({ providers });
    controller.open('model');
    expect(store.getSnapshot().menu?.kind).toBe('provider');
    expect(store.getSnapshot().menu?.items[0]?.id).toBe('anthropic');
  });

  it('navigates from the model menu to a preset provider and model', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
    ];
    const { store, controller, selectCatalogModel } = makeController({
      models: [{ id: 'local', label: 'local', description: 'local model' }],
      providers,
    });
    controller.open('model');
    controller.move(1); // Connect a provider…
    controller.choose();
    expect(store.getSnapshot().menu?.kind).toBe('provider');
    controller.choose(); // provider
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('provider-model'));
    controller.choose(); // model
    await vi.waitFor(() => expect(selectCatalogModel).toHaveBeenCalledWith('anthropic', 'claude-x'));
    await vi.waitFor(() => expect(store.getSnapshot().menu).toBeUndefined());
  });

  it('keeps the provider menu open when preset selection is cancelled', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
    ];
    const { store, controller, selectCatalogModel } = makeController({ providers });
    selectCatalogModel.mockResolvedValueOnce(false);
    controller.open('model');
    controller.choose(); // provider
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('provider-model'));
    controller.choose(); // model
    await vi.waitFor(() => expect(selectCatalogModel).toHaveBeenCalled());
    expect(store.getSnapshot().menu?.kind).toBe('provider-model');
  });

  it('selects a grouped provider model from the model menu', async () => {
    const { store, controller, selectCatalogModel } = makeController({
      models: [
        { id: 'claude-x', label: 'Claude X', provider: 'anthropic', section: 'Anthropic' },
      ],
    });
    controller.open('model');
    expect(store.getSnapshot().menu?.items[0]?.section).toBe('Anthropic');
    controller.choose();
    await vi.waitFor(() =>
      expect(selectCatalogModel).toHaveBeenCalledWith('anthropic', 'claude-x'),
    );
    await vi.waitFor(() => expect(store.getSnapshot().menu).toBeUndefined());
  });

  it('filters grouped models by their visible name', () => {
    const { store, controller } = makeController({
      models: [
        { id: 'claude-x', label: 'Claude X', provider: 'anthropic', section: 'Anthropic' },
        { id: 'gpt-x', label: 'GPT X', provider: 'openai', section: 'OpenAI' },
      ],
    });
    controller.open('model');
    controller.setInput('gpt');
    expect(store.getSnapshot().menu?.items.map((item) => item.id)).toEqual(['gpt-x']);
  });

  it('offers the set-key row and reopens the provider menu after saving', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
    ];
    const { store, controller, updateProviderKey } = makeController({ providers });
    controller.open('model');
    controller.choose(); // provider
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('provider-model'));
    controller.move(1); // Set/update API key…
    controller.choose();
    await vi.waitFor(() => expect(updateProviderKey).toHaveBeenCalledWith('anthropic'));
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('provider-model'));
  });

  it('offers disconnect for a stored key and closes after removal', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        canDisconnect: true,
        models: [{ id: 'claude-x', label: 'Claude X' }],
      },
    ];
    const { store, controller, disconnectProvider } = makeController({ providers });
    controller.open('model'); // provider picker
    controller.choose(); // provider
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('provider-model'));
    controller.move(2); // Set/update API key…, then Disconnect provider…
    controller.choose();
    await vi.waitFor(() => expect(disconnectProvider).toHaveBeenCalledWith('anthropic'));
    await vi.waitFor(() => expect(store.getSnapshot().menu).toBeUndefined());
  });

  it('removes a configured model and reopens /models', async () => {
    const { store, controller, removeConfiguredModel } = makeController({
      models: [
        { id: 'local', label: 'Local', section: 'Custom' },
        { id: 'cloud', label: 'Cloud', section: 'Gemini' },
      ],
      removableModels: [{ id: 'local', label: 'Local' }],
    });
    controller.open('model');
    const index =
      store.getSnapshot().menu?.items.findIndex(
        (item) => item.id === REMOVE_CONFIGURED_MENU_ITEM,
      ) ?? -1;
    expect(index).toBeGreaterThanOrEqual(0);
    controller.setIndex(index);
    controller.choose();
    expect(store.getSnapshot().menu?.kind).toBe('remove-model');
    controller.choose();
    await vi.waitFor(() => expect(removeConfiguredModel).toHaveBeenCalledWith('local'));
    await vi.waitFor(() => expect(store.getSnapshot().menu?.kind).toBe('model'));
  });

  it('disconnects a provider from the root /models menu', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        canDisconnect: true,
        models: [{ id: 'claude-x', label: 'Claude X' }],
      },
    ];
    const { store, controller, disconnectProvider } = makeController({
      models: [
        { id: 'claude-x', label: 'Claude X', provider: 'anthropic', section: 'Anthropic' },
      ],
      providers,
    });
    controller.open('model');
    const index =
      store.getSnapshot().menu?.items.findIndex(
        (item) => item.id === DISCONNECT_PROVIDER_MENU_ITEM,
      ) ?? -1;
    expect(index).toBeGreaterThanOrEqual(0);
    controller.setIndex(index);
    controller.choose();
    expect(store.getSnapshot().menu?.kind).toBe('provider-disconnect');
    controller.choose();
    await vi.waitFor(() => expect(disconnectProvider).toHaveBeenCalledWith('anthropic'));
    await vi.waitFor(() => expect(store.getSnapshot().menu).toBeUndefined());
  });

  it('keeps the provider picker open when the key prompt is cancelled', async () => {
    const providers: ProviderChoice[] = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        canSetKey: true,
        models: [{ id: 'claude-x', label: 'Claude X', description: 'claude-x · key required' }],
      },
    ];
    const { store, controller, ensureProviderKey } = makeController({ providers });
    ensureProviderKey.mockResolvedValueOnce(false);
    controller.open('model');
    controller.choose(); // provider
    await vi.waitFor(() => expect(ensureProviderKey).toHaveBeenCalledWith('anthropic'));
    expect(store.getSnapshot().menu?.kind).toBe('provider');
  });

  it('wraps arrow moves but stops page moves at the ends', () => {
    const { store, controller } = makeController();
    controller.open('sidebar-actions');
    controller.page(-5);
    expect(store.getSnapshot().menu?.index).toBe(0);
    controller.page(5);
    expect(store.getSnapshot().menu?.index).toBe(1);
    controller.move(1);
    expect(store.getSnapshot().menu?.index).toBe(0);
  });

  it('previews a theme under the cursor and restores it on back', () => {
    const { store, controller, applyTheme } = makeController();
    controller.open('theme');
    controller.page(1);
    expect(store.getSnapshot().themePreview).toBe(themes()[1]?.id);
    controller.back();
    expect(store.getSnapshot().menu).toBeUndefined();
    expect(store.getSnapshot().themePreview).toBeUndefined();
    expect(applyTheme).not.toHaveBeenCalled();
  });

  it('clears a theme preview when another menu replaces it', () => {
    const { store, controller } = makeController();
    controller.open('theme');
    controller.move(1);
    controller.open('effort');
    expect(store.getSnapshot().themePreview).toBeUndefined();
  });

  it('runs a palette command and switches tabs', () => {
    const { store, controller, runPrompt } = makeController();
    controller.open('palette');
    controller.setIndex(PALETTE_COMMANDS.findIndex((entry) => entry.command === '/help'));
    controller.choose();
    expect(store.getSnapshot().menu?.args?.tab).toBe('keys');
    controller.choose(); // a key row runs nothing
    expect(runPrompt).not.toHaveBeenCalled();
    controller.nextTab(1);
    expect(store.getSnapshot().menu?.args?.tab).toBe('commands');
    controller.choose();
    expect(runPrompt).toHaveBeenCalledWith(PALETTE_COMMANDS[0]?.command);
    expect(store.getSnapshot().menu).toBeUndefined();
  });

  it('inserts a custom command from the palette for arguments instead of running it', () => {
    const { store, controller, runPrompt } = makeController({
      customCommands: [{ command: '/review', description: 'Review service' }],
    });
    controller.open('palette');
    const index = store.getSnapshot().menu!.items.findIndex((item) => item.id === '/review');
    controller.setIndex(index);
    controller.choose();
    expect(runPrompt).not.toHaveBeenCalled();
    expect(store.getSnapshot().menu).toBeUndefined();
    expect(store.getSnapshot().focus).toBe('input');
    expect(store.getSnapshot().input).toBe('/review ');
  });

  it('closes a context menu after its action, outside the workspace', () => {
    const { store, controller, openHostForm, toggleTarget } = makeController();
    const host = views[0]!.host.name;
    const choose = (id: string) => {
      controller.open('host-actions', { host }, { x: 3, y: 4 });
      const items = store.getSnapshot().menu!.items;
      controller.setIndex(items.findIndex((item) => item.id === id));
      controller.choose();
    };
    choose('edit-host');
    expect(openHostForm).toHaveBeenCalledWith('edit', { host }, false);
    expect(store.getSnapshot().menu).toBeUndefined();
    choose('target');
    expect(toggleTarget).toHaveBeenCalledWith(host);
  });

  it('keeps nested context menus at the same position', () => {
    const { store, controller } = makeController();
    controller.open('groups', {}, { x: 2, y: 5 });
    controller.choose();
    expect(store.getSnapshot().menu).toMatchObject({
      kind: 'group-actions',
      anchor: { x: 2, y: 5 },
    });
    controller.back();
    expect(store.getSnapshot().menu).toMatchObject({ kind: 'groups', anchor: { x: 2, y: 5 } });
  });

  it('returns to the same row when stepping back', () => {
    const { store, controller } = makeController();
    controller.open('hosts');
    controller.setIndex(7); // Rename group…
    controller.choose();
    controller.back();
    expect(store.getSnapshot().menu).toMatchObject({ kind: 'hosts', index: 7 });
  });
});

describe('outside press dismissal', () => {
  const anchored = { anchor: { x: 3, y: 4 } };

  it('dismisses a floating menu with either the primary or secondary button', () => {
    expect(dismissesAnchoredMenu(anchored, 0)).toBe(true);
    expect(dismissesAnchoredMenu(anchored, 2)).toBe(true);
  });

  it('leaves modal menus, middle presses, and no menu alone', () => {
    expect(dismissesAnchoredMenu({}, 0)).toBe(false);
    expect(dismissesAnchoredMenu(anchored, 1)).toBe(false);
    expect(dismissesAnchoredMenu(undefined, 2)).toBe(false);
  });
});
