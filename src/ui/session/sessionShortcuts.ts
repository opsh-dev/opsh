import type { SessionSummary } from '../../schema/session.js';
import type { Tone } from '../../util/tone.js';
import type { UiStateDeps } from '../controllerDeps.js';
import type { MenuArgs, MenuKind } from '../menu/types.js';

export interface SessionShortcutsDeps extends UiStateDeps {
  sessions: () => {
    refreshChoices(): Promise<readonly SessionSummary[] | undefined>;
    remove(id: string, title?: string): Promise<boolean>;
  };
  menu: () => {
    open(kind: MenuKind, args?: MenuArgs): void;
    push(kind: MenuKind, args?: MenuArgs): void;
    refresh(): void;
  };
  showToast: (text: string, tone?: Tone, durationMs?: number) => void;
}

/** The session picker's delete/rename shortcuts and armed-delete state. */
export class SessionShortcuts {
  private armed?: { id: string; at: number };
  private armTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: SessionShortcutsDeps) {}

  async openSessionsMenu(): Promise<void> {
    this.clearDeleteArm();
    const choices = await this.deps.sessions().refreshChoices();
    if (!choices) return;
    this.deps.menu().open('sessions');
  }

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

  sessionDeleteShortcut(): void {
    const menu = this.deps.getState().menu;
    if (!menu || menu.kind !== 'sessions') return;
    const item = menu.items[menu.index];
    if (!item || !item.id.startsWith('session:')) {
      this.clearDeleteArm();
      this.deps.showToast('Select a saved session to delete.', 'warn', 2000);
      return;
    }
    const id = item.id.slice('session:'.length);
    const now = Date.now();
    if (
      this.armed?.id === id &&
      menu.danger === item.id &&
      now - this.armed.at <= 2000
    ) {
      this.clearDeleteArm();
      void this.deps.sessions().remove(id, item.label).then((removed) => {
        // Keep the picker open so several sessions can be deleted in a row.
        if (removed) this.deps.menu().refresh();
        else this.deps.showToast('Could not delete the session.', 'error', 3000);
      });
      return;
    }
    if (this.armTimer) clearTimeout(this.armTimer);
    this.armed = { id, at: now };
    // SearchableList matches item ids, which include the `session:` prefix.
    this.deps.update({ menu: { ...menu, danger: item.id } });
    this.armTimer = setTimeout(() => {
      this.armTimer = undefined;
      this.armed = undefined;
      const current = this.deps.getState().menu;
      if (current?.kind === 'sessions' && current.danger === item.id) {
        this.deps.update({ menu: { ...current, danger: undefined } });
      }
    }, 2000);
    this.armTimer.unref?.();
  }

  sessionRenameShortcut(): void {
    const menu = this.deps.getState().menu;
    if (!menu || menu.kind !== 'sessions') return;
    const item = menu.items[menu.index];
    if (!item || !item.id.startsWith('session:')) {
      this.clearDeleteArm();
      this.deps.showToast('Select a saved session to rename.', 'warn', 2000);
      return;
    }
    this.clearDeleteArm();
    this.deps.menu().push('rename-session', {
      sessionId: item.id.slice('session:'.length),
      sessionTitle: item.label,
      returnToParent: true,
    });
  }
}
