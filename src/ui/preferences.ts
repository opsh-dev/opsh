import { saveState, type OpshState } from '../config/state.js';
import type { EffortSetting } from '../llm/effort.js';
import { DEFAULT_THEME_ID, isThemeId } from './theme.js';

const SAVE_DELAY_MS = 100;

/**
 * Owns the persisted UI/session preferences in state.json: theme, sidebar
 * layout, active model, per-model reasoning effort, and closed session tabs. Writes are serialized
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

  get theme(): string {
    return isThemeId(this.state.theme) ? this.state.theme : DEFAULT_THEME_ID;
  }

  get sidebarWidth(): number | undefined {
    return this.state.sidebarWidth;
  }

  get sidebarHidden(): boolean {
    return this.state.sidebarHidden ?? false;
  }

  get hiddenSessionIds(): string[] {
    return [...(this.state.hiddenSessions ?? [])];
  }

  /** Ordered tab row saved by the last run; undefined means migrate from hiddenSessions. */
  get openSessionIds(): string[] | undefined {
    return this.state.openSessions ? [...this.state.openSessions] : undefined;
  }

  setOpenSessionIds(ids: readonly string[]): void {
    const next = [...new Set(ids.filter((id) => /^ses_[A-Za-z0-9_-]+$/.test(id)))].slice(0, 1_000);
    const current = this.state.openSessions;
    if (
      current &&
      current.length === next.length &&
      current.every((id, index) => id === next[index])
    ) {
      return;
    }
    const { hiddenSessions, ...rest } = this.state;
    void hiddenSessions;
    this.state = { ...rest, openSessions: next };
    this.scheduleSave();
  }

  setSessionHidden(id: string, hidden: boolean): void {
    const current = new Set(this.state.hiddenSessions ?? []);
    const had = current.has(id);
    if (hidden) current.add(id);
    else current.delete(id);
    if (had === hidden) return;
    this.state = { ...this.state, hiddenSessions: [...current] };
    this.scheduleSave();
  }

  get activeModel(): string | undefined {
    return this.state.activeModel;
  }

  get effortByModel(): Record<string, EffortSetting> {
    return { ...(this.state.effortByModel ?? {}) };
  }

  setTheme(theme: string): void {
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
