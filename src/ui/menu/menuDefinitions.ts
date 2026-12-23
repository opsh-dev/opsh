import { UNGROUPED } from '../../core/group.js';
import type { UiErrorDeps, UiNoticeDeps, UiStateDeps } from '../controllerDeps.js';
import type { GroupActionId, HostActionId, PickAction } from '../hosts/hostActions.js';
import {
  buildDisconnectProviderMenu,
  buildEffortMenu,
  buildGroupActionsMenu,
  buildGroupPickMenu,
  buildGroupsMenu,
  buildGroupTargetMenu,
  buildHostActionsMenu,
  buildHostPickMenu,
  buildHostsMenu,
  buildModelMenu,
  buildMcpMenu,
  buildMcpServerMenu,
  buildPackagesMenu,
  buildPaletteMenu,
  buildPolicyMenu,
  buildProviderMenu,
  buildProviderModelMenu,
  buildRemoveConfiguredModelMenu,
  buildRunMenu,
  buildRunbookSaveMenu,
  buildRunbookVariablesMenu,
  buildRunbooksMenu,
  buildLabelTurnMenu,
  buildTurnActionsMenu,
  buildSessionsMenu,
  buildTreeMenu,
  buildRenameSessionMenu,
  buildSidebarActionsMenu,
  buildTabActionsMenu,
  buildTargetMenu,
  buildThemeMenu,
  DISCONNECT_MENU_ITEM,
  DISCONNECT_PROVIDER_MENU_ITEM,
  menuRoot,
  PROVIDERS_MENU_ITEM,
  REMOVE_CONFIGURED_MENU_ITEM,
  SET_KEY_MENU_ITEM,
  type McpChoice,
  type ModelChoice,
  type PackageChoice,
  type ProviderChoice,
  type RunbookChoice,
} from './menu.js';
import type { MenuArgs, MenuItem, MenuKind, MenuState } from './types.js';
import type { ContextTurn, SessionSummary } from '../../schema/session.js';

export interface MenuDeps extends UiStateDeps, UiNoticeDeps, UiErrorDeps {
  models: () => ModelChoice[];
  removableModels: () => ModelChoice[];
  runbooks: () => readonly RunbookChoice[];
  runRunbook: (id: string, variables: string) => Promise<boolean>;
  canSaveRunbook: (turnId: string) => boolean;
  saveRunbookFromTurn: (turnId: string) => Promise<void>;
  chooseRunbookSaveLocation: (location: 'user' | 'project') => Promise<void>;
  sessions: () => SessionSummary[];
  treeTurns: () => readonly ContextTurn[];
  leafId: () => string | undefined;
  switchLeaf: (turnId: string) => Promise<boolean>;
  forkFrom: (turnId: string) => Promise<boolean>;
  copyTurnPrompt: (turnId: string) => void;
  currentLabel: () => string | undefined;
  labelLeaf: (label: string) => Promise<boolean>;
  currentSessionId: () => string | undefined;
  newSession: () => void;
  renameSession: (id: string, title: string) => void;
  copySessionId: (id: string) => void;
  requestDeleteSession: (id: string, title: string) => void;
  closeSessionTab: (id: string) => void;
  resumeSession: (id: string) => Promise<void>;
  providers: () => ProviderChoice[];
  mcpServers: () => readonly McpChoice[];
  mcpIssues: () => readonly string[];
  packages: () => readonly PackageChoice[];
  packageIssues: () => readonly string[];
  applyTarget: (expression: string) => void;
  selectModel: (id: string) => Promise<void>;
  ensureProviderKey: (providerId: string) => Promise<boolean>;
  selectCatalogModel: (providerId: string, modelId: string) => Promise<boolean>;
  updateProviderKey: (providerId: string) => Promise<boolean>;
  disconnectProvider: (providerId: string) => Promise<boolean>;
  removeConfiguredModel: (id: string) => Promise<boolean>;
  setEffort: (value: string) => void;
  requestApprovalMode: (mode: string) => void;
  applyTheme: (id: string) => void;
  runPrompt: (input: string) => void;
  customCommands: () => readonly { command: string; description: string }[];
  connectCommand: (arg: string) => Promise<void>;
  disconnectCommand: (arg: string) => Promise<void>;
  reconnectCommand: (arg: string) => Promise<void>;
  runDirect: (raw: string) => Promise<void>;
  toggleTarget: (host: string) => void;
  openHostForm: (
    mode: 'add' | 'edit',
    defaults?: { host?: string; group?: string },
    hosts?: boolean,
  ) => void;
  requestDeleteHost: (name?: string, hosts?: boolean) => void;
  openGroupPrompt: (mode: 'create' | 'rename', originalName?: string, hosts?: boolean) => void;
  requestDeleteGroup: (name: string, hosts?: boolean) => void;
  moveHostToGroup: (hostName: string, groupName: string | null) => void;
  shiftGroup: (source: string, delta: -1 | 1) => void;
}

/** Navigation a definition may use; implemented by `MenuController`. */
export interface MenuNavigation {
  /** Open a nested step of the current menu. */
  push: (kind: MenuKind, args?: MenuArgs) => void;
  back: () => void;
  close: () => void;
  /** Rebuild the current step from fresh state. */
  refresh: () => void;
  /** Leave a flow: back to the /hosts actions, or closed anywhere else. */
  finish: () => void;
  switchTab: (tab: string) => void;
}

/** What one menu shows and does. Everything else is shared by the controller. */
export interface MenuDefinition {
  /** Returns nothing, after telling the operator why, when it cannot open. */
  build: (args: MenuArgs) => MenuState | undefined;
  choose?: (item: MenuItem, menu: MenuState) => void;
  /** Enter in a multi-select list. */
  apply?: (menu: MenuState) => void;
  /** Enter in a free-form field. */
  submit?: (value: string, menu: MenuState) => void;
  /** The cursor moved to another row. */
  highlight?: (item: MenuItem) => void;
  /** Another menu, or none, replaced this one. */
  leave?: () => void;
}

export function menuDefinitions(
  deps: MenuDeps,
  nav: MenuNavigation,
): Record<MenuKind, MenuDefinition> {
  const inWorkspace = (menu: MenuState): boolean => menuRoot(menu).kind === 'hosts';
  const currentModel = (): string | undefined => deps.getState().modelId || undefined;
  const closeIf = (done: boolean): void => {
    if (done) nav.close();
  };

  const runHostAction = (action: HostActionId, host: string, menu: MenuState): void => {
    if (action === 'move-host') {
      nav.push('group-target', { host });
      return;
    }
    const hosts = inWorkspace(menu);
    nav.finish();
    switch (action) {
      case 'connect':
        void deps.connectCommand(host);
        return;
      case 'disconnect':
        void deps.disconnectCommand(host);
        return;
      case 'reconnect':
        void deps.reconnectCommand(host);
        return;
      case 'target':
        deps.toggleTarget(host);
        return;
      case 'edit-host':
        deps.openHostForm('edit', { host }, hosts);
        return;
      case 'delete-host':
        deps.requestDeleteHost(host, hosts);
        return;
    }
  };

  const runGroupAction = (action: GroupActionId, group: string, menu: MenuState): void => {
    const hosts = inWorkspace(menu);
    nav.finish();
    switch (action) {
      case 'add':
        deps.openHostForm('add', { group }, hosts);
        return;
      case 'rename-group':
        deps.openGroupPrompt('rename', group, hosts);
        return;
      case 'delete-group':
        deps.requestDeleteGroup(group, hosts);
        return;
      case 'move-group-up':
        deps.shiftGroup(group, -1);
        return;
      case 'move-group-down':
        deps.shiftGroup(group, 1);
        return;
    }
  };

  /** Rows shared by the /hosts root and the sidebar's empty-space menu. */
  const runCollectionAction = (id: string, menu: MenuState): void => {
    const hosts = inWorkspace(menu);
    nav.finish();
    if (id === 'add') deps.openHostForm('add', undefined, hosts);
    else deps.openGroupPrompt('create', undefined, hosts);
  };

  const applyTargetSelection = (menu: MenuState): void => {
    if (menu.selected.length === 0) {
      deps.error('Select at least one host, tag, or group.');
      return;
    }
    nav.close();
    deps.applyTarget(menu.selected.includes('all') ? 'all' : menu.selected.join(','));
  };

  return {
    palette: {
      build: (args) => buildPaletteMenu(args.tab, deps.customCommands()),
      choose: (item, menu) => {
        if (menu.args?.tab === 'keys') return;
        // Selecting /help keeps the overlay open and jumps to the key reference.
        if (item.id === '/help') {
          nav.switchTab('keys');
          return;
        }
        if (deps.customCommands().some((entry) => entry.command === item.id)) {
          nav.close();
          deps.update({ focus: 'input', input: `${item.id} ` });
          return;
        }
        nav.close();
        deps.update({ focus: 'input', input: '' });
        deps.runPrompt(item.id);
      },
    },
    theme: {
      build: () => buildThemeMenu(deps.getState().themeId),
      highlight: (item) => deps.update({ themePreview: item.id }),
      // Clearing the preview restores the confirmed theme on the next render.
      leave: () => deps.update({ themePreview: undefined }),
      choose: (item) => {
        deps.applyTheme(item.id);
        nav.close();
      },
    },
    model: {
      build: () => {
        const models = deps.models();
        const providers = deps.providers();
        if (models.length > 0) {
          return buildModelMenu(
            models,
            currentModel(),
            providers.length > 0,
            deps.removableModels().length > 0,
            providers.some((provider) => provider.canDisconnect),
          );
        }
        if (providers.length > 0) return buildProviderMenu(providers);
        deps.notice(
          'No models are available. Add entries under llm.models in ~/.config/opsh/config.yaml.',
          'warn',
        );
        return undefined;
      },
      choose: (item) => {
        if (item.id === PROVIDERS_MENU_ITEM) nav.push('provider');
        else if (item.id === REMOVE_CONFIGURED_MENU_ITEM) nav.push('remove-model');
        else if (item.id === DISCONNECT_PROVIDER_MENU_ITEM) nav.push('provider-disconnect');
        else if (item.providerId) {
          void deps.selectCatalogModel(item.providerId, item.id).then(closeIf);
        } else {
          nav.close();
          void deps.selectModel(item.id);
        }
      },
    },
    'remove-model': {
      build: () => {
        const models = deps.removableModels();
        if (models.length > 0) return buildRemoveConfiguredModelMenu(models, currentModel());
        deps.notice('No configured models are available to remove.', 'warn');
        return undefined;
      },
      choose: (item) => {
        void deps.removeConfiguredModel(item.id).then((removed) => {
          if (removed) nav.back();
        });
      },
    },
    provider: {
      build: () => {
        const providers = deps.providers();
        if (providers.length > 0) return buildProviderMenu(providers);
        deps.notice('No provider presets are available.', 'warn');
        return undefined;
      },
      choose: (item) => {
        void deps.ensureProviderKey(item.id).then((ready) => {
          if (ready) nav.push('provider-model', { provider: item.id });
        });
      },
    },
    'provider-disconnect': {
      build: () => {
        const providers = deps.providers().filter((provider) => provider.canDisconnect);
        if (providers.length > 0) return buildDisconnectProviderMenu(providers);
        deps.notice('No providers with stored API keys are connected.', 'warn');
        return undefined;
      },
      choose: (item) => {
        void deps.disconnectProvider(item.id).then(closeIf);
      },
    },
    'provider-model': {
      build: (args) => {
        const provider = deps.providers().find((entry) => entry.id === args.provider);
        if (provider) return buildProviderModelMenu(provider, currentModel());
        deps.error(`Provider "${args.provider}" is no longer available.`);
        return undefined;
      },
      choose: (item, menu) => {
        const provider = menu.args?.provider;
        if (!provider) return;
        if (item.id === SET_KEY_MENU_ITEM) {
          void deps.updateProviderKey(provider).then((saved) => {
            if (saved) nav.refresh();
          });
        } else if (item.id === DISCONNECT_MENU_ITEM) {
          void deps.disconnectProvider(provider).then(closeIf);
        } else {
          void deps.selectCatalogModel(provider, item.id).then(closeIf);
        }
      },
    },
    effort: {
      build: () => buildEffortMenu(deps.getState().effort),
      choose: (item) => {
        nav.close();
        deps.setEffort(item.id);
      },
    },
    policy: {
      build: () => {
        const state = deps.getState();
        return buildPolicyMenu(state.approvalMode, state.approvalLocked);
      },
      choose: (item) => {
        nav.close();
        deps.requestApprovalMode(item.id);
      },
    },
    sessions: {
      build: () => buildSessionsMenu(deps.sessions(), deps.currentSessionId()),
      choose: (item) => {
        nav.close();
        if (item.id.startsWith('session:')) {
          void deps.resumeSession(item.id.slice('session:'.length));
        }
      },
    },
    tree: {
      build: () => {
        const turns = deps.treeTurns();
        if (turns.length === 0) {
          deps.error('This session has no turns to switch to.');
          return undefined;
        }
        return buildTreeMenu(turns, deps.leafId());
      },
      choose: (item) => {
        if (!item.id.startsWith('turn:')) return;
        nav.close();
        void deps.switchLeaf(item.id.slice('turn:'.length));
      },
    },
    'label-turn': {
      build: () => {
        if (deps.treeTurns().length === 0) {
          deps.error('This session has no turn to label.');
          return undefined;
        }
        return buildLabelTurnMenu(deps.currentLabel() ?? '');
      },
      submit: (value) => {
        nav.close();
        void deps.labelLeaf(value);
      },
    },
    'turn-actions': {
      build: (args) =>
        args.turnId
          ? buildTurnActionsMenu(
              args.turnId === deps.leafId(),
              deps.canSaveRunbook(args.turnId),
            )
          : undefined,
      choose: (item, menu) => {
        const turnId = menu.args?.turnId;
        if (!turnId) return;
        nav.close();
        if (item.id === 'copy-prompt') deps.copyTurnPrompt(turnId);
        else if (item.id === 'save-runbook') void deps.saveRunbookFromTurn(turnId);
        else if (item.id === 'switch-turn') void deps.switchLeaf(turnId);
        else if (item.id === 'fork-turn') void deps.forkFrom(turnId);
      },
    },
    'runbook-save': {
      build: () => buildRunbookSaveMenu(),
      choose: (item) => {
        nav.close();
        void deps.chooseRunbookSaveLocation(item.id === 'project' ? 'project' : 'user');
      },
    },
    'tab-actions': {
      build: (args) =>
        args.sessionId ? buildTabActionsMenu(args.sessionTitle ?? 'Session') : undefined,
      choose: (item, menu) => {
        const id = menu.args?.sessionId;
        if (!id) return;
        const title = menu.args?.sessionTitle ?? 'Session';
        switch (item.id) {
          case 'new-session':
            nav.close();
            deps.newSession();
            return;
          case 'rename-session':
            nav.push('rename-session', { ...menu.args });
            return;
          case 'copy-session-id':
            nav.close();
            deps.copySessionId(id);
            return;
          case 'delete-session':
            nav.close();
            deps.requestDeleteSession(id, title);
            return;
          case 'close-session':
            nav.close();
            deps.closeSessionTab(id);
            return;
        }
      },
    },
    'rename-session': {
      build: (args) => buildRenameSessionMenu(args.sessionTitle ?? ''),
      submit: (value, menu) => {
        const title = value.trim();
        if (!title) {
          deps.notice('Session name cannot be empty.', 'warn');
          return;
        }
        const id = menu.args?.sessionId;
        if (!id) return;
        deps.renameSession(id, title);
        if (menu.args?.returnToParent) nav.back();
        else nav.close();
      },
    },
    target: {
      build: () => {
        const state = deps.getState();
        return buildTargetMenu(state.targetExpression, state.targetHosts, state.hosts);
      },
      apply: applyTargetSelection,
      submit: (value, menu) => {
        if (!value) {
          applyTargetSelection(menu);
          return;
        }
        nav.close();
        deps.applyTarget(value);
      },
    },
    run: {
      build: () => buildRunMenu(),
      submit: (value) => {
        if (!value) {
          deps.error('Enter a command to run.');
          return;
        }
        nav.close();
        void deps.runDirect(value);
      },
    },
    runbook: {
      build: () => {
        const runbooks = deps.runbooks();
        if (runbooks.length > 0) return buildRunbooksMenu(runbooks);
        deps.notice(
          'No runbooks found. Add YAML files under ~/.config/opsh/runbooks/ or .opsh/runbooks/.',
          'warn',
        );
        return undefined;
      },
      choose: (item) => {
        const runbook = deps.runbooks().find((entry) => entry.id === item.id);
        if (!runbook) return;
        if (runbook.variables.some((variable) => variable.secret !== true)) {
          nav.push('runbook-vars', { runbookId: runbook.id });
          return;
        }
        nav.close();
        void deps.runRunbook(runbook.id, '');
      },
    },
    'runbook-vars': {
      build: (args) => {
        const runbook = deps.runbooks().find((entry) => entry.id === args.runbookId);
        if (runbook) return buildRunbookVariablesMenu(runbook);
        deps.error(`Runbook "${args.runbookId ?? ''}" is no longer available.`);
        return undefined;
      },
      submit: (value, menu) => {
        const id = menu.args?.runbookId;
        if (!id) return;
        void deps.runRunbook(id, value).then((started) => {
          if (started) nav.close();
        });
      },
    },
    hosts: {
      build: () => buildHostsMenu(),
      choose: (item, menu) => {
        if (item.id === 'add' || item.id === 'create-group') {
          runCollectionAction(item.id, menu);
          return;
        }
        const action = item.id as PickAction;
        const group =
          action === 'rename-group' ||
          action === 'delete-group' ||
          action === 'move-group-up' ||
          action === 'move-group-down';
        nav.push(group ? 'group-pick' : 'host-pick', { action });
      },
    },
    'host-pick': {
      build: (args) => {
        const { hosts } = deps.getState();
        if (hosts.length > 0) return buildHostPickMenu(args.action as PickAction, hosts);
        deps.error('No hosts configured. Add one from /hosts or run "opsh hosts add".');
        return undefined;
      },
      choose: (item, menu) =>
        runHostAction(menu.args?.action as HostActionId, item.id, menu),
      apply: (menu) => {
        // Enter on an unchecked list applies the row under the cursor. Space
        // still builds a multi-host selection first.
        const cursor = menu.items[menu.index];
        const ids = menu.selected.length > 0 ? menu.selected : cursor ? [cursor.id] : [];
        if (ids.length === 0) return;
        runHostAction(
          menu.args?.action as HostActionId,
          ids.includes('all') ? 'all' : ids.join(','),
          menu,
        );
      },
    },
    'group-pick': {
      build: (args) => {
        const state = deps.getState();
        const menu = buildGroupPickMenu(args.action as PickAction, state.hosts, state.groups);
        if (menu.items.length > 0) return menu;
        deps.error('No groups configured. Create one with /hosts.');
        return undefined;
      },
      choose: (item, menu) =>
        runGroupAction(menu.args?.action as GroupActionId, item.id, menu),
    },
    'group-target': {
      build: (args) => {
        const state = deps.getState();
        return args.host
          ? buildGroupTargetMenu(args.host, state.hosts, state.groups)
          : undefined;
      },
      choose: (item, menu) => {
        const host = menu.args?.host;
        if (!host) return;
        nav.finish();
        deps.moveHostToGroup(host, item.id === UNGROUPED ? null : item.id);
      },
    },
    'host-actions': {
      build: (args) => {
        const state = deps.getState();
        const view = state.hosts.find((entry) => entry.host.name === args.host);
        return view
          ? buildHostActionsMenu(view, state.targetHosts.includes(view.host.name))
          : undefined;
      },
      choose: (item, menu) => {
        if (menu.args?.host) runHostAction(item.id as HostActionId, menu.args.host, menu);
      },
    },
    groups: {
      build: () => {
        const state = deps.getState();
        const menu = buildGroupsMenu(state.hosts, state.groups);
        return menu.items.length > 0 ? menu : undefined;
      },
      choose: (item) => nav.push('group-actions', { group: item.id }),
    },
    'group-actions': {
      build: (args) => {
        const state = deps.getState();
        return args.group
          ? buildGroupActionsMenu(args.group, state.hosts, state.groups)
          : undefined;
      },
      choose: (item, menu) => {
        if (menu.args?.group) runGroupAction(item.id as GroupActionId, menu.args.group, menu);
      },
    },
    'sidebar-actions': {
      build: () => buildSidebarActionsMenu(),
      choose: (item, menu) => runCollectionAction(item.id, menu),
    },
    mcp: {
      build: () => {
        const servers = deps.mcpServers();
        if (servers.length === 0) {
          deps.notice(
            'No MCP servers configured. Add one with "opsh mcp add" or edit ~/.config/opsh/mcp.yaml.',
            'warn',
          );
          return undefined;
        }
        const issues = deps.mcpIssues();
        return buildMcpMenu(
          servers,
          issues.length > 0
            ? `${issues.length} configuration warning${issues.length === 1 ? '' : 's'}; see /context or "opsh mcp list".`
            : undefined,
        );
      },
      choose: (item) => {
        if (!item.id.startsWith('server:')) return;
        nav.push('mcp-server', { mcpServer: item.id.slice('server:'.length) });
      },
    },
    'mcp-server': {
      build: (args) => {
        const server = deps.mcpServers().find((entry) => entry.name === args.mcpServer);
        if (!server) {
          deps.error(`MCP server "${args.mcpServer ?? ''}" is no longer configured.`);
          return undefined;
        }
        return buildMcpServerMenu(server);
      },
    },
    packages: {
      build: () => {
        const packages = deps.packages();
        if (packages.length === 0) {
          deps.notice(
            'No packages loaded. Add one with "opsh packages add <source>".',
            'warn',
          );
          return undefined;
        }
        const issues = deps.packageIssues();
        return buildPackagesMenu(
          packages,
          issues.length > 0
            ? `${issues.length} package warning${issues.length === 1 ? '' : 's'}; see /context or "opsh packages list".`
            : undefined,
        );
      },
    },
  };
}
