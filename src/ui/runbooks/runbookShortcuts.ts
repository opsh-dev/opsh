import type { Tone } from '../../util/tone.js';
import type { UiStateDeps } from '../controllerDeps.js';
import type { MenuArgs, MenuKind } from '../menu/types.js';

export interface RunbookShortcutsDeps extends UiStateDeps {
  runbooks: () => {
    remove(id: string, name?: string): Promise<boolean>;
  };
  menu: () => {
    open(kind: MenuKind, args?: MenuArgs): void;
    refresh(): void;
  };
  showToast: (text: string, tone?: Tone, durationMs?: number) => void;
}

/** The runbook picker's double-Ctrl+D armed delete state. */
export class RunbookShortcuts {
  private armed?: { id: string; at: number };
  private armTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: RunbookShortcutsDeps) {}

  /** Drop a pending delete arm and remove its red row highlight. */
  clearDeleteArm(): void {
    if (this.armTimer) {
      clearTimeout(this.armTimer);
      this.armTimer = undefined;
    }
    this.armed = undefined;
    const menu = this.deps.getState().menu;
    if (menu?.danger) this.deps.update({ menu: { ...menu, danger: undefined } });
  }

  runbookDeleteShortcut(): void {
    const menu = this.deps.getState().menu;
    if (!menu || menu.kind !== 'runbook') return;
    const item = menu.items[menu.index];
    if (!item) {
      this.clearDeleteArm();
      this.deps.showToast('Select a runbook to delete.', 'warn', 2000);
      return;
    }
    const now = Date.now();
    if (this.armed?.id === item.id && menu.danger === item.id && now - this.armed.at <= 2000) {
      this.clearDeleteArm();
      void this.deps.runbooks().remove(item.id, item.label).then((removed) => {
        // Keep the picker open so several runbooks can be deleted in a row.
        if (removed) this.deps.menu().refresh();
        else this.deps.showToast('Could not delete the runbook.', 'error', 3000);
      });
      return;
    }
    if (this.armTimer) clearTimeout(this.armTimer);
    this.armed = { id: item.id, at: now };
    this.deps.update({ menu: { ...menu, danger: item.id } });
    this.armTimer = setTimeout(() => {
      this.armTimer = undefined;
      this.armed = undefined;
      const current = this.deps.getState().menu;
      if (current?.kind === 'runbook' && current.danger === item.id) {
        this.deps.update({ menu: { ...current, danger: undefined } });
      }
    }, 2000);
    this.armTimer.unref?.();
  }
}
