import { UNGROUPED } from '../core/group.js';
import type { Tone } from './format.js';
import {
  buildConnectionMenu,
  buildEffortMenu,
  buildGroupPickMenu,
  buildGroupTargetMenu,
  buildHostPickMenu,
  buildHostsMenu,
  buildModelMenu,
  buildPolicyMenu,
  buildRunMenu,
  buildTargetMenu,
  isHostsWorkspaceKind,
  type ModelChoice,
} from './commandMenu.js';
import type {
  CommandMenuKind,
  CommandMenuState,
  CommandMenuItem,
  HostsMenuAction,
  UIState,
} from './state.js';

export interface CommandMenuDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  models: () => ModelChoice[];
  applyTarget: (expression: string) => void;
  selectModel: (id: string) => Promise<void>;
  setEffort: (value: string) => void;
  requestApprovalMode: (mode: string) => void;
  connectCommand: (arg: string) => Promise<void>;
  disconnectCommand: (arg: string) => Promise<void>;
  reconnectCommand: (arg: string) => Promise<void>;
  runDirect: (raw: string) => Promise<void>;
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

/**
 * Owns the command picker. Slash commands never take inline arguments: they
 * either perform an immediate action, print a report, or open one of these menus.
 */
export class CommandMenuController {
  constructor(private readonly deps: CommandMenuDeps) {}

  open(kind: CommandMenuKind): void {
    const state = this.deps.getState();
    let menu: CommandMenuState;
    switch (kind) {
      case 'model': {
        const models = this.deps.models();
        if (models.length === 0) {
          this.deps.notice(
            'No models configured. Add entries under llm.models in ~/.config/opsh/config.yaml.',
            'warn',
          );
          return;
        }
        menu = buildModelMenu(models, state.modelId || undefined);
        break;
      }
      case 'effort':
        menu = buildEffortMenu(state.effort);
        break;
      case 'policy':
        menu = buildPolicyMenu(state.approvalMode, state.approvalLocked);
        break;
      case 'target':
        menu = buildTargetMenu(state.targetExpression, state.targetHosts, state.hosts);
        break;
      case 'connect':
      case 'disconnect':
      case 'reconnect':
        if (state.hosts.length === 0) {
          this.deps.error('No hosts configured. Add one with "a" in the sidebar or run "opsh hosts import".');
          return;
        }
        menu = buildConnectionMenu(kind, state.hosts);
        break;
      case 'run':
        menu = buildRunMenu();
        break;
      case 'hosts':
        menu = buildHostsMenu();
        break;
      case 'host-pick':
      case 'group-pick':
      case 'group-target':
        // These pickers are opened from /hosts with a pending action.
        return;
    }
    this.deps.update({ commandMenu: menu });
  }

  private openHostPick(action: 'edit-host' | 'delete-host' | 'move-host'): void {
    const state = this.deps.getState();
    if (state.hosts.length === 0) {
      this.deps.error('No hosts configured. Add one from /hosts or run "opsh hosts add".');
      return;
    }
    this.deps.update({ commandMenu: buildHostPickMenu(action, state.hosts) });
  }

  private openGroupPick(
    action: 'rename-group' | 'delete-group' | 'move-group-up' | 'move-group-down',
  ): void {
    const state = this.deps.getState();
    const menu = buildGroupPickMenu(action, state.hosts, state.groups);
    if (menu.items.length === 0) {
      this.deps.error('No groups configured. Create one with /hosts.');
      return;
    }
    this.deps.update({ commandMenu: menu });
  }

  private openGroupTarget(hostName: string): void {
    const state = this.deps.getState();
    this.deps.update({
      commandMenu: buildGroupTargetMenu(hostName, state.hosts, state.groups),
    });
  }

  close(): void {
    if (this.deps.getState().commandMenu) this.deps.update({ commandMenu: undefined });
  }

  /** Esc: step back to the /hosts root menu before closing the workspace. */
  back(): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu) return;
    if (menu.kind === 'hosts') {
      this.close();
      return;
    }
    if (isHostsWorkspaceKind(menu.kind)) {
      this.showHostsRoot();
      return;
    }
    this.close();
  }

  private showHostsRoot(): void {
    this.deps.update({ commandMenu: buildHostsMenu() });
  }

  move(delta: number): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu || menu.inputFocused || menu.items.length === 0) return;
    const length = menu.items.length;
    const index = (menu.index + delta + length) % length;
    this.deps.update({ commandMenu: { ...menu, index } });
  }

  /** Absolute selection for mouse hover; repeated events are idempotent. */
  setIndex(index: number): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu || menu.items.length === 0) return;
    const next = Math.max(0, Math.min(menu.items.length - 1, Math.trunc(index)));
    if (next !== menu.index) this.deps.update({ commandMenu: { ...menu, index: next } });
  }

  /** Toggle the item under the cursor in a multi-select menu. */
  toggle(): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu || !menu.multiple || menu.inputFocused) return;
    const item = menu.items[menu.index];
    if (!item) return;
    let selected: string[];
    if (item.id === 'all') {
      selected = menu.selected.includes('all') ? [] : ['all'];
    } else {
      const withoutAll = menu.selected.filter((id) => id !== 'all');
      selected = withoutAll.includes(item.id)
        ? withoutAll.filter((id) => id !== item.id)
        : [...withoutAll, item.id];
    }
    this.deps.update({ commandMenu: { ...menu, selected } });
  }

  setInput(value: string): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu?.input) return;
    this.deps.update({
      commandMenu: { ...menu, input: { ...menu.input, value } },
    });
  }

  focusInput(focused: boolean): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu?.input || menu.inputFocused === focused) return;
    this.deps.update({ commandMenu: { ...menu, inputFocused: focused } });
  }

  choose(): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu) return;
    if (menu.inputFocused && menu.input) {
      this.submitInput();
      return;
    }
    if (menu.multiple) {
      this.applySelection(menu);
      return;
    }
    const item = menu.items[menu.index];
    if (item) this.applyItem(menu, item);
  }

  submitInput(): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu?.input) return;
    const value = menu.input.value.trim();
    if (menu.kind === 'run') {
      if (!value) {
        this.deps.error('Enter a command to run.');
        return;
      }
      this.close();
      void this.deps.runDirect(value);
      return;
    }
    if (menu.kind === 'target') {
      if (value) {
        this.close();
        this.deps.applyTarget(value);
        return;
      }
      this.applySelection(menu);
      return;
    }
    this.applySelection(menu);
  }

  private applyItem(menu: CommandMenuState, item: CommandMenuItem): void {
    switch (menu.kind) {
      case 'model':
        this.close();
        void this.deps.selectModel(item.id);
        return;
      case 'effort':
        this.close();
        this.deps.setEffort(item.id);
        return;
      case 'policy':
        this.close();
        this.deps.requestApprovalMode(item.id);
        return;
      case 'reconnect':
        this.showHostsRoot();
        void this.deps.reconnectCommand(item.id);
        return;
      case 'hosts':
        this.applyHostsAction(item.id as HostsMenuAction);
        return;
      case 'host-pick':
        if (menu.action === 'edit-host') {
          this.showHostsRoot();
          this.deps.openHostForm('edit', { host: item.id }, true);
        } else if (menu.action === 'delete-host') {
          this.showHostsRoot();
          this.deps.requestDeleteHost(item.id, true);
        } else if (menu.action === 'move-host') {
          this.openGroupTarget(item.id);
        }
        return;
      case 'group-pick':
        if (menu.action === 'rename-group') {
          this.showHostsRoot();
          this.deps.openGroupPrompt('rename', item.id, true);
        } else if (menu.action === 'delete-group') {
          this.showHostsRoot();
          this.deps.requestDeleteGroup(item.id, true);
        } else if (menu.action === 'move-group-up') {
          this.deps.shiftGroup(item.id, -1);
          this.showHostsRoot();
        } else if (menu.action === 'move-group-down') {
          this.deps.shiftGroup(item.id, 1);
          this.showHostsRoot();
        }
        return;
      case 'group-target':
        if (menu.host) {
          this.deps.moveHostToGroup(
            menu.host,
            item.id === UNGROUPED ? null : item.id,
          );
          this.showHostsRoot();
        }
        return;
      default:
        this.applySelection(menu);
    }
  }

  private applyHostsAction(action: HostsMenuAction): void {
    switch (action) {
      case 'add':
        this.showHostsRoot();
        this.deps.openHostForm('add', undefined, true);
        return;
      case 'edit-host':
        this.openHostPick('edit-host');
        return;
      case 'delete-host':
        this.openHostPick('delete-host');
        return;
      case 'connect':
        this.open('connect');
        return;
      case 'disconnect':
        this.open('disconnect');
        return;
      case 'reconnect':
        this.open('reconnect');
        return;
      case 'create-group':
        this.showHostsRoot();
        this.deps.openGroupPrompt('create', undefined, true);
        return;
      case 'rename-group':
        this.openGroupPick('rename-group');
        return;
      case 'delete-group':
        this.openGroupPick('delete-group');
        return;
      case 'move-host':
        this.openHostPick('move-host');
        return;
      case 'move-group-up':
        this.openGroupPick('move-group-up');
        return;
      case 'move-group-down':
        this.openGroupPick('move-group-down');
        return;
    }
  }

  private applySelection(menu: CommandMenuState): void {
    switch (menu.kind) {
      case 'target': {
        if (menu.selected.length === 0) {
          this.deps.error('Select at least one host, tag, or group.');
          return;
        }
        const expression = menu.selected.includes('all') ? 'all' : menu.selected.join(',');
        this.close();
        this.deps.applyTarget(expression);
        return;
      }
      case 'connect':
      case 'disconnect': {
        // Enter on an unchecked row applies that row. Space still builds a
        // multi-host selection without requiring a second confirmation step.
        const selected =
          menu.selected.length > 0
            ? menu.selected
            : menu.items[menu.index]
              ? [menu.items[menu.index]!.id]
              : [];
        if (selected.length === 0) {
          this.deps.error(`Select at least one host to ${menu.kind}.`);
          return;
        }
        const arg = selected.includes('all') ? 'all' : selected.join(',');
        this.showHostsRoot();
        if (menu.kind === 'connect') void this.deps.connectCommand(arg);
        else void this.deps.disconnectCommand(arg);
        return;
      }
      default:
        return;
    }
  }
}
