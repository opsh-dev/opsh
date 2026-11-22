import { describe, expect, it, vi } from 'vitest';
import type { HostView } from '../../src/core/types.js';
import {
  buildConnectionMenu,
  buildEffortMenu,
  buildHostsMenu,
  buildModelMenu,
  buildPolicyMenu,
  buildProviderMenu,
  buildProviderModelMenu,
  buildRunMenu,
  buildTargetMenu,
  DISCONNECT_PROVIDER_MENU_ITEM,
  filterMenuItems,
  menuBreadcrumb,
  menuEmptyMessage,
  NO_MATCH_MENU_ITEM,
  PROVIDERS_MENU_ITEM,
  REMOVE_CONFIGURED_MENU_ITEM,
  SET_KEY_MENU_ITEM,
  type ModelChoice,
  type ProviderChoice,
} from '../../src/ui/commandMenu.js';
import { CommandMenuController } from '../../src/ui/commandMenuController.js';
import { UIStore } from '../../src/ui/store.js';
import { hosts } from './fixtures.js';

const views: HostView[] = hosts.map((host) => ({
  host,
  status: host.name === 'bastion' ? 'connected' : 'disconnected',
  attempt: 0,
}));

describe('command menu breadcrumbs', () => {
  it('labels only nested model and host flows', () => {
    // Root titles already name their section, so their breadcrumb is omitted.
    expect(menuBreadcrumb({ kind: 'model' })).toBeUndefined();
    expect(menuBreadcrumb({ kind: 'hosts' })).toBeUndefined();
    expect(menuBreadcrumb({ kind: 'provider' })).toBe('Models');
    expect(menuBreadcrumb({ kind: 'provider-model' })).toBe('Models');
    expect(menuBreadcrumb({ kind: 'group-pick' })).toBe('Hosts');
    expect(menuBreadcrumb({ kind: 'connect' })).toBe('Hosts');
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
    const menu = buildConnectionMenu('connect', views);
    expect(menu.multiple).toBe(true);
    expect(menu.items.map((item) => item.id)).toEqual([
      'all',
      ...views.map((view) => view.host.name),
    ]);
    expect(menu.selected).toEqual([]);
  });

  it('offers one host for reconnect', () => {
    const menu = buildConnectionMenu('reconnect', views);
    expect(menu.multiple).toBe(false);
    expect(menu.items.every((item) => item.id !== 'all')).toBe(true);
  });

  it('marks the active policy and effort', () => {
    const policy = buildPolicyMenu('build', false);
    expect(policy.items.map((item) => item.id)).toEqual(['plan', 'build']);
    expect(policy.items.map((item) => item.label)).toEqual(['Plan', 'Build']);
    expect(policy.title).toBe('Approval mode · Build');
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
    expect(models.provider).toBe('anthropic');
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
  const controller = new CommandMenuController({
    getState: () => store.getSnapshot(),
    update: (patch) => store.update(patch),
    notice: vi.fn(),
    error,
    models: () => options.models ?? [],
    removableModels: () => options.removableModels ?? [],
    providers: () => options.providers ?? [],
    applyTarget,
    selectModel,
    ensureProviderKey,
    selectCatalogModel,
    updateProviderKey,
    disconnectProvider,
    removeConfiguredModel,
    setEffort: vi.fn(),
    requestApprovalMode: vi.fn(),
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
  };
}

describe('command menu interaction', () => {
  it('sets the menu index absolutely for repeated hover events', () => {
    const { store, controller } = makeController();
    controller.open('hosts');
    controller.setIndex(2);
    controller.setIndex(2);
    controller.setIndex(2);
    expect(store.getSnapshot().commandMenu?.index).toBe(2);
    controller.setIndex(1);
    expect(store.getSnapshot().commandMenu?.index).toBe(1);
  });

  it('keeps all exclusive in multi-select menus', () => {
    const { store, controller } = makeController();
    controller.open('target');
    controller.toggle(); // all
    expect(store.getSnapshot().commandMenu?.selected).toEqual(['all']);

    controller.move(1);
    controller.toggle(); // web-01 clears all
    expect(store.getSnapshot().commandMenu?.selected).toEqual(['web-01']);

    controller.move(-1);
    controller.toggle(); // all clears web-01
    expect(store.getSnapshot().commandMenu?.selected).toEqual(['all']);
  });

  it('applies the checked target terms', () => {
    const { store, controller, applyTarget } = makeController();
    controller.open('target');
    controller.move(1);
    controller.toggle();
    controller.choose();
    expect(applyTarget).toHaveBeenCalledWith('web-01');
    expect(store.getSnapshot().commandMenu).toBeUndefined();
  });

  it('keeps the menu open when nothing is selected', () => {
    const { store, controller, applyTarget, error } = makeController();
    controller.open('target');
    controller.choose();
    expect(applyTarget).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    expect(store.getSnapshot().commandMenu).toBeDefined();
  });

  it('submits the run field and closes the menu', () => {
    const { store, controller, runDirect } = makeController();
    controller.open('run');
    controller.setInput('df -P -h');
    controller.submitInput();
    expect(runDirect).toHaveBeenCalledWith('df -P -h');
    expect(store.getSnapshot().commandMenu).toBeUndefined();
  });

  it('applies a typed target expression instead of the checkboxes', () => {
    const { store, controller, applyTarget } = makeController();
    controller.open('target');
    controller.setInput('tag:web AND NOT tag:staging');
    controller.focusInput(true);
    controller.submitInput();
    expect(applyTarget).toHaveBeenCalledWith('tag:web AND NOT tag:staging');
    expect(store.getSnapshot().commandMenu).toBeUndefined();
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
    expect(store.getSnapshot().commandMenu?.kind).toBe('hosts');
  });

  it('steps back to the /hosts root before closing', () => {
    const { store, controller } = makeController();
    controller.open('hosts');
    controller.move(1); // Edit host…
    controller.choose();
    expect(store.getSnapshot().commandMenu?.kind).toBe('host-pick');
    controller.back();
    expect(store.getSnapshot().commandMenu?.kind).toBe('hosts');
    controller.back();
    expect(store.getSnapshot().commandMenu).toBeUndefined();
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
    expect(store.getSnapshot().commandMenu?.items.map((item) => item.id)).toEqual(['openai']);
    controller.choose(); // open the filtered provider
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model'));
    expect(store.getSnapshot().commandMenu?.provider).toBe('openai');
    controller.setInput('gpt');
    expect(store.getSnapshot().commandMenu?.items.map((item) => item.id)).toEqual(['gpt-x']);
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
    expect(store.getSnapshot().commandMenu?.items[0]?.id).toBe(NO_MATCH_MENU_ITEM);
    controller.choose();
    expect(selectCatalogModel).not.toHaveBeenCalled();
    expect(store.getSnapshot().commandMenu?.kind).toBe('provider');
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
    expect(store.getSnapshot().commandMenu?.kind).toBe('provider');
    expect(store.getSnapshot().commandMenu?.items[0]?.id).toBe('anthropic');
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
    expect(store.getSnapshot().commandMenu?.kind).toBe('provider');
    controller.choose(); // provider
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model'));
    controller.choose(); // model
    await vi.waitFor(() => expect(selectCatalogModel).toHaveBeenCalledWith('anthropic', 'claude-x'));
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu).toBeUndefined());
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
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model'));
    controller.choose(); // model
    await vi.waitFor(() => expect(selectCatalogModel).toHaveBeenCalled());
    expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model');
  });

  it('selects a grouped provider model from the model menu', async () => {
    const { store, controller, selectCatalogModel } = makeController({
      models: [
        { id: 'claude-x', label: 'Claude X', provider: 'anthropic', section: 'Anthropic' },
      ],
    });
    controller.open('model');
    expect(store.getSnapshot().commandMenu?.items[0]?.section).toBe('Anthropic');
    controller.choose();
    await vi.waitFor(() =>
      expect(selectCatalogModel).toHaveBeenCalledWith('anthropic', 'claude-x'),
    );
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu).toBeUndefined());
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
    expect(store.getSnapshot().commandMenu?.items.map((item) => item.id)).toEqual(['gpt-x']);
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
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model'));
    controller.move(1); // Set/update API key…
    controller.choose();
    await vi.waitFor(() => expect(updateProviderKey).toHaveBeenCalledWith('anthropic'));
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model'));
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
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('provider-model'));
    controller.move(2); // Set/update API key…, then Disconnect provider…
    controller.choose();
    await vi.waitFor(() => expect(disconnectProvider).toHaveBeenCalledWith('anthropic'));
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu).toBeUndefined());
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
      store.getSnapshot().commandMenu?.items.findIndex(
        (item) => item.id === REMOVE_CONFIGURED_MENU_ITEM,
      ) ?? -1;
    expect(index).toBeGreaterThanOrEqual(0);
    controller.setIndex(index);
    controller.choose();
    expect(store.getSnapshot().commandMenu?.kind).toBe('remove-model');
    controller.choose();
    await vi.waitFor(() => expect(removeConfiguredModel).toHaveBeenCalledWith('local'));
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu?.kind).toBe('model'));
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
      store.getSnapshot().commandMenu?.items.findIndex(
        (item) => item.id === DISCONNECT_PROVIDER_MENU_ITEM,
      ) ?? -1;
    expect(index).toBeGreaterThanOrEqual(0);
    controller.setIndex(index);
    controller.choose();
    expect(store.getSnapshot().commandMenu?.kind).toBe('provider-disconnect');
    controller.choose();
    await vi.waitFor(() => expect(disconnectProvider).toHaveBeenCalledWith('anthropic'));
    await vi.waitFor(() => expect(store.getSnapshot().commandMenu).toBeUndefined());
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
    expect(store.getSnapshot().commandMenu?.kind).toBe('provider');
  });
});
