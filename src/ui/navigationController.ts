import { targetCountLabel } from '../core/target.js';
import type { Tone } from './format.js';
import type { UIState } from './state.js';

export interface NavigationDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  runPrompt: (input: string) => void;
  hostCount: () => number;
  persistSidebarWidth: (width: number) => void;
  persistSidebarHidden: (hidden: boolean) => void;
  /** Shared prompt recall history. */
  history: () => readonly string[];
  appendHistory: (text: string) => void;
  /** Replace the prompt from history and place the caret at the start or end. */
  recallHistory: (input: string, cursor: 'start' | 'end') => void;
}

/**
 * Focus, sidebar, prompt editing, transcript scrolling, and the collapse toggle. These are the controller actions the React key handler
 * calls directly.
 */
export class NavigationController {
  private historyIndex = -1;
  private historyDraft = '';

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

  /** Add or remove a host from the target set; defaults to the sidebar cursor. */
  toggleSidebarTarget(hostName = this.selectedHostName()): void {
    const state = this.deps.getState();
    if (!hostName) return;
    const selected = new Set(state.targetHosts);
    if (selected.has(hostName)) selected.delete(hostName);
    else selected.add(hostName);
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
    // A direct edit (typing, deleting, clearing, completion) starts a new
    // draft: the next Up should begin from the newest history entry instead of
    // continuing from an older position.
    this.historyIndex = -1;
    this.historyDraft = '';
    this.deps.update({ input });
  }

  submitInput(): void {
    const input = this.deps.getState().input;
    if (!input.trim()) return;
    if (!input.trimStart().startsWith('/')) this.deps.appendHistory(input);
    this.historyIndex = -1;
    this.historyDraft = '';
    this.deps.update({ input: '' });
    this.deps.runPrompt(input);
  }

  history(delta: number): void {
    const entries = this.deps.history();
    if (!entries.length) return;
    if (this.historyIndex === -1 && delta < 0) {
      this.historyDraft = this.deps.getState().input;
    }
    if (delta < 0) {
      this.historyIndex = this.historyIndex === -1 ? entries.length - 1 : Math.max(0, this.historyIndex - 1);
      this.deps.recallHistory(entries[this.historyIndex] ?? '', 'start');
      return;
    }
    if (this.historyIndex === -1) return;
    if (this.historyIndex < entries.length - 1) {
      this.historyIndex += 1;
      this.deps.recallHistory(entries[this.historyIndex] ?? '', 'end');
      return;
    }
    this.historyIndex = -1;
    this.deps.recallHistory(this.historyDraft, 'end');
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
          searches: existing?.searches ?? 0,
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
}
