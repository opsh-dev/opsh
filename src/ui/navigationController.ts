import { targetCountLabel } from '../core/target.js';
import type { Tone } from './format.js';
import { PALETTE_COMMANDS } from './palette.js';
import { KEY_BINDINGS, type PaletteView } from './help.js';
import type { UIState } from './state.js';
import { themes } from './theme.js';

export interface NavigationDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  runPrompt: (input: string) => void;
  hostCount: () => number;
  /** Persist the confirmed theme without touching a live preview. */
  persistTheme: (theme: string) => void;
  persistSidebarWidth: (width: number) => void;
  persistSidebarHidden: (hidden: boolean) => void;
}

/**
 * Focus, sidebar, prompt editing, transcript scrolling, palette state, and the
 * collapse toggle. These are the controller actions the React key handler
 * calls directly.
 */
export class NavigationController {
  private inputHistory: string[] = [];
  private historyIndex = -1;

  constructor(private readonly deps: NavigationDeps) {}

  setFocus(focus: 'input' | 'sidebar'): void {
    this.deps.update({ focus });
  }

  toggleFocus(): void {
    if (this.deps.getState().sidebarHidden) {
      this.deps.update({ focus: 'input' });
      return;
    }
    this.deps.update({ focus: this.deps.getState().focus === 'input' ? 'sidebar' : 'input' });
  }

  toggleSidebar(): void {
    this.setSidebarHidden(!this.deps.getState().sidebarHidden);
  }

  setSidebarHidden(hidden: boolean): void {
    const state = this.deps.getState();
    if (state.sidebarHidden === hidden) return;
    this.deps.update({
      sidebarHidden: hidden,
      ...(hidden && state.focus === 'sidebar' ? { focus: 'input' as const } : {}),
    });
    this.deps.persistSidebarHidden(hidden);
  }

  sidebarMove(delta: number): void {
    const state = this.deps.getState();
    if (state.hosts.length === 0) return;
    const max = state.hosts.length - 1;
    let index = state.sidebarIndex + delta;
    if (index < 0) index = max;
    if (index > max) index = 0;
    this.deps.update({ sidebarIndex: index });
  }

  setSidebarWidth(width: number): void {
    if (!Number.isFinite(width)) return;
    const next = Math.max(1, Math.round(width));
    this.deps.update({ sidebarWidth: next });
    this.deps.persistSidebarWidth(next);
  }

  /** Focus the sidebar and move the cursor to a host selected with the mouse. */
  selectSidebarHost(index: number): void {
    const state = this.deps.getState();
    if (state.hosts.length === 0) return;
    const clamped = Math.max(0, Math.min(index, state.hosts.length - 1));
    this.deps.update({ sidebarIndex: clamped, focus: 'sidebar' });
  }

  toggleSidebarTarget(): void {
    const state = this.deps.getState();
    const host = state.hosts[state.sidebarIndex]?.host;
    if (!host) return;
    const selected = new Set(state.targetHosts);
    if (selected.has(host.name)) selected.delete(host.name);
    else selected.add(host.name);
    const names = [...selected];
    this.deps.update({
      targetExpression: 'manual',
      targetHosts: names,
      targetLabel: targetCountLabel('manual', names.length, this.deps.hostCount()),
    });
  }

  selectedHostName(): string | undefined {
    const state = this.deps.getState();
    return state.hosts[state.sidebarIndex]?.host.name;
  }

  setInput(input: string): void {
    this.deps.update({ input });
  }

  submitInput(): void {
    const input = this.deps.getState().input;
    if (!input.trim()) return;
    this.inputHistory.push(input);
    this.historyIndex = -1;
    this.deps.update({ input: '', scrollBack: 0 });
    this.deps.runPrompt(input);
  }

  history(delta: number): void {
    if (!this.inputHistory.length) return;
    if (this.historyIndex === -1) this.historyIndex = this.inputHistory.length;
    this.historyIndex = Math.max(0, Math.min(this.inputHistory.length - 1, this.historyIndex + delta));
    this.setInput(this.inputHistory[this.historyIndex] ?? '');
  }


  /**
   * Toggle the execution block for one agent turn, or the newest turn when no
   * id is supplied. Clicking a summary line passes its turn id directly.
   */
  toggleTurn(turnId?: string): void {
    const state = this.deps.getState();
    const newest = [...state.transcript]
      .reverse()
      .find((item) => 'turnId' in item && item.turnId !== undefined);
    const newestId = newest && 'turnId' in newest ? newest.turnId : undefined;
    // Ctrl+O always targets the newest turn, matching the documented shortcut.
    // An older turn can still be toggled by clicking its summary line, which
    // passes an explicit id.
    const id = turnId ?? newestId ?? state.activeTurnId;
    if (!id) {
      this.toggleLastHostOutput();
      return;
    }
    const existing = state.turns[id];
    const first = state.transcript.find((item) => 'turnId' in item && item.turnId === id);
    this.deps.update({
      turns: {
        ...state.turns,
        [id]: {
          id,
          expanded: !(existing?.expanded ?? false),
          startedAt: existing?.startedAt ?? first?.at ?? Date.now(),
          thoughts: existing?.thoughts ?? 0,
          commands: existing?.commands ?? 0,
          edits: existing?.edits ?? 0,
          reads: existing?.reads ?? 0,
          ...(existing?.finishedAt !== undefined ? { finishedAt: existing.finishedAt } : {}),
        },
      },
      activeTurnId: id,
    });
  }

  /** Backwards-compatible alias for the old Ctrl+O action. */
  toggleLastOutput(): void {
    this.toggleTurn();
  }

  /** Collapse or expand the newest standalone host result (legacy fallback). */
  private toggleLastHostOutput(): void {
    const transcript = [...this.deps.getState().transcript];
    for (let i = transcript.length - 1; i >= 0; i--) {
      const item = transcript[i]!;
      if (item.kind === 'host-output') {
        transcript[i] = { ...item, collapsed: !item.collapsed };
        this.deps.update({ transcript });
        return;
      }
    }
    this.deps.notice('No agent turn or command output blocks to collapse.');
  }

  /** Open the theme picker at the confirmed theme, without changing it yet. */
  openThemes(): void {
    const state = this.deps.getState();
    const index = Math.max(
      0,
      themes().findIndex((entry) => entry.id === state.themeId),
    );
    this.deps.update({
      themeMenu: { index },
      themePreview: undefined,
      focus: 'input',
    });
  }

  closeThemes(): void {
    // Clearing the preview restores the confirmed theme on the next render.
    this.deps.update({ themeMenu: undefined, themePreview: undefined });
  }

  /** Hover/keyboard preview. It applies live but does not change `themeId`. */
  previewTheme(index: number): void {
    const state = this.deps.getState();
    if (!state.themeMenu) return;
    const list = themes();
    const next = Math.max(0, Math.min(list.length - 1, Math.trunc(index)));
    if (next === state.themeMenu.index && state.themePreview === list[next]?.id) return;
    this.deps.update({
      themeMenu: { index: next },
      themePreview: list[next]?.id,
    });
  }

  themeMove(delta: number): void {
    const state = this.deps.getState();
    const list = themes();
    if (!state.themeMenu || list.length === 0) return;
    const next = (state.themeMenu.index + delta + list.length) % list.length;
    this.previewTheme(next);
  }

  /** Commit the previewed theme, or the one under the cursor when none was previewed. */
  chooseTheme(): void {
    const state = this.deps.getState();
    if (!state.themeMenu) return;
    const entry = themes()[state.themeMenu.index];
    if (!entry) {
      this.closeThemes();
      return;
    }
    this.deps.update({
      themeId: entry.id,
      themePreview: undefined,
      themeMenu: undefined,
    });
    this.deps.persistTheme(entry.id);
  }

  openPalette(view: PaletteView = 'commands'): void {
    this.deps.update({
      palette: true,
      paletteView: view,
      paletteIndex: 0,
    });
  }

  closePalette(): void {
    this.deps.update({ palette: false });
  }

  togglePaletteView(): void {
    const state = this.deps.getState();
    const view: PaletteView = state.paletteView === 'commands' ? 'keys' : 'commands';
    this.deps.update({ palette: true, paletteView: view, paletteIndex: 0 });
  }

  setPaletteIndex(index: number): void {
    const state = this.deps.getState();
    const length =
      state.paletteView === 'commands' ? PALETTE_COMMANDS.length : KEY_BINDINGS.length;
    const next = Math.max(0, Math.min(Math.max(0, length - 1), Math.trunc(index)));
    if (next !== state.paletteIndex) this.deps.update({ paletteIndex: next });
  }

  paletteMove(delta: number): void {
    const state = this.deps.getState();
    const length =
      state.paletteView === 'commands' ? PALETTE_COMMANDS.length : KEY_BINDINGS.length;
    const max = length - 1;
    let index = state.paletteIndex + delta;
    if (state.paletteView === 'keys') {
      index = Math.max(0, Math.min(max, index));
    } else {
      if (index < 0) index = max;
      if (index > max) index = 0;
    }
    this.deps.update({ paletteIndex: index });
  }

  choosePalette(): void {
    const state = this.deps.getState();
    if (state.paletteView !== 'commands') return;
    const entry = PALETTE_COMMANDS[state.paletteIndex];
    if (!entry) return;
    // Selecting /help keeps the overlay open and jumps to the shortcut reference.
    if (entry.command === '/help') {
      this.deps.update({ paletteView: 'keys', paletteIndex: 0 });
      return;
    }
    this.deps.update({ palette: false, focus: 'input', input: '' });
    this.deps.runPrompt(entry.command);
  }
}
