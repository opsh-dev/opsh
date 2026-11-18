import { describe, expect, it, vi } from 'vitest';
import type { HostView } from '../../src/core/types.js';
import {
  buildConnectionMenu,
  buildEffortMenu,
  buildModelMenu,
  buildPolicyMenu,
  buildTargetMenu,
} from '../../src/ui/commandMenu.js';
import { CommandMenuController } from '../../src/ui/commandMenuController.js';
import { UIStore } from '../../src/ui/store.js';
import { hosts } from './fixtures.js';

const views: HostView[] = hosts.map((host) => ({
  host,
  status: host.name === 'bastion' ? 'connected' : 'disconnected',
  attempt: 0,
}));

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
    const policy = buildPolicyMenu('balanced', false);
    expect(policy.items.find((item) => item.selected)?.id).toBe('balanced');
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
});

function makeController() {
  const store = new UIStore();
  store.update({
    hosts: views,
    targetExpression: '',
    targetHosts: [],
  });
  const applyTarget = vi.fn();
  const error = vi.fn();
  const runDirect = vi.fn(async () => {});
  const reconnectCommand = vi.fn(async () => {});
  const controller = new CommandMenuController({
    getState: () => store.getSnapshot(),
    update: (patch) => store.update(patch),
    notice: vi.fn(),
    error,
    models: () => [],
    applyTarget,
    selectModel: vi.fn(async () => {}),
    setEffort: vi.fn(),
    requestApprovalMode: vi.fn(),
    connectCommand: vi.fn(async () => {}),
    disconnectCommand: vi.fn(async () => {}),
    reconnectCommand,
    runDirect,
  });
  return { store, controller, applyTarget, error, runDirect, reconnectCommand };
}

describe('command menu interaction', () => {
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

  it('reconnects the chosen host', () => {
    const { controller, reconnectCommand } = makeController();
    controller.open('reconnect');
    controller.move(1);
    controller.choose();
    expect(reconnectCommand).toHaveBeenCalledWith(views[1]?.host.name);
  });
});
