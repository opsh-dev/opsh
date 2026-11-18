import { saveState, type OpshState } from '../config/state.js';
import type { EffortSetting } from '../llm/effort.js';
import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from './theme.js';

const SAVE_DELAY_MS = 100;

/**
 * Owns the persisted UI/session preferences in state.json: theme, sidebar
 * layout, active model, and per-model reasoning effort. Writes are serialized
 * and coalesced so dragging the sidebar cannot queue hundreds of file writes.
 */
export class UiPreferences {
  private state: OpshState;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saveQueue: Promise<void> = Promise.resolve();
  private dirty = false;

  constructor(
    initial: OpshState = {},
    private readonly warn?: (message: string) => void,
  ) {
    const { theme, ...rest } = initial;
    this.state = {
      ...rest,
      ...(isThemeId(theme) ? { theme } : {}),
    };
  }

  get theme(): ThemeId {
    return isThemeId(this.state.theme) ? this.state.theme : DEFAULT_THEME_ID;
  }

  get sidebarWidth(): number | undefined {
    return this.state.sidebarWidth;
  }

  get sidebarHidden(): boolean {
    return this.state.sidebarHidden ?? false;
  }

  get activeModel(): string | undefined {
    return this.state.activeModel;
  }

  get effortByModel(): Record<string, EffortSetting> {
    return { ...(this.state.effortByModel ?? {}) };
  }

  setTheme(theme: ThemeId): void {
    if (this.theme === theme) return;
    this.state = { ...this.state, theme };
    this.scheduleSave(0);
  }

  setSidebarWidth(width: number): void {
    if (!Number.isFinite(width)) return;
    const next = Math.max(1, Math.round(width));
    if (this.state.sidebarWidth === next) return;
    this.state = { ...this.state, sidebarWidth: next };
    this.scheduleSave();
  }

  setSidebarHidden(hidden: boolean): void {
    if (this.sidebarHidden === hidden) return;
    this.state = { ...this.state, sidebarHidden: hidden };
    this.scheduleSave();
  }

  setSession(activeModel: string | undefined, effortByModel: Record<string, EffortSetting>): void {
    this.state = {
      ...this.state,
      ...(activeModel ? { activeModel } : {}),
      ...(Object.keys(effortByModel).length > 0
        ? { effortByModel: { ...effortByModel } }
        : {}),
    };
    this.scheduleSave(0);
  }

  /** Resolve after every pending write has finished. */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    this.drain();
    await this.saveQueue;
  }

  private scheduleSave(delay = SAVE_DELAY_MS): void {
    this.dirty = true;
    if (delay === 0) {
      if (this.saveTimer) {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
      }
      this.drain();
      return;
    }
    if (this.saveTimer) return;
    const timer = setTimeout(() => {
      this.saveTimer = undefined;
      this.drain();
    }, delay);
    timer.unref?.();
    this.saveTimer = timer;
  }

  private drain(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const snapshot = { ...this.state };
    this.saveQueue = this.saveQueue.then(async () => {
      try {
        await saveState(snapshot);
      } catch (error) {
        this.warn?.(`Could not persist session state: ${(error as Error).message}`);
      }
    });
  }
}
