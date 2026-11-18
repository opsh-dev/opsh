import type { Tone } from './format.js';
import {
  buildConnectionMenu,
  buildEffortMenu,
  buildModelMenu,
  buildPolicyMenu,
  buildRunMenu,
  buildTargetMenu,
  type ModelChoice,
} from './commandMenu.js';
import type {
  CommandMenuKind,
  CommandMenuState,
  CommandMenuItem,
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
    }
    this.deps.update({ commandMenu: menu });
  }

  close(): void {
    if (this.deps.getState().commandMenu) this.deps.update({ commandMenu: undefined });
  }

  move(delta: number): void {
    const menu = this.deps.getState().commandMenu;
    if (!menu || menu.inputFocused || menu.items.length === 0) return;
    const length = menu.items.length;
    const index = (menu.index + delta + length) % length;
    this.deps.update({ commandMenu: { ...menu, index } });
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
        this.close();
        void this.deps.reconnectCommand(item.id);
        return;
      default:
        this.applySelection(menu);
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
        if (menu.selected.length === 0) {
          this.deps.error(`Select at least one host to ${menu.kind}.`);
          return;
        }
        const arg = menu.selected.includes('all') ? 'all' : menu.selected.join(',');
        this.close();
        if (menu.kind === 'connect') void this.deps.connectCommand(arg);
        else void this.deps.disconnectCommand(arg);
        return;
      }
      default:
        return;
    }
  }
}
