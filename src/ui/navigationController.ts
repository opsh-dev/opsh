import { targetCountLabel } from '../core/target.js';
import type { Tone } from './format.js';
import {
  backspaceAtCursor,
  clampCursor,
  deleteAtCursor,
  insertTextAtCursor,
  moveCursor,
  moveCursorVisualLine,
  textLength,
} from './input.js';
import { PALETTE_COMMANDS } from './palette.js';
import { KEY_BINDINGS, type PaletteView } from './help.js';
import type { UIState } from './state.js';

export interface NavigationDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  runPrompt: (input: string) => void;
  hostCount: () => number;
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

  setInput(input: string, cursor = textLength(input)): void {
    this.deps.update({ input, inputCursor: clampCursor(input, cursor), inputSelection: undefined });
  }

  setInputCursor(cursor: number): void {
    const state = this.deps.getState();
    this.deps.update({
      inputCursor: clampCursor(state.input, cursor),
      inputSelection: undefined,
    });
  }

  moveInputCursor(delta: number): void {
    const state = this.deps.getState();
    this.deps.update({
      inputCursor: moveCursor(state.input, state.inputCursor, delta),
      inputSelection: undefined,
    });
  }

  moveInputCursorLine(delta: number, width: number): void {
    const state = this.deps.getState();
    this.deps.update({
      inputCursor: moveCursorVisualLine(state.input, state.inputCursor, delta, width),
      inputSelection: undefined,
    });
  }

  insertInput(text: string): void {
    const state = this.deps.getState();
    const next = insertTextAtCursor(state.input, state.inputCursor, text);
    this.deps.update({ input: next.text, inputCursor: next.cursor, inputSelection: undefined });
  }

  backspaceInput(): void {
    const state = this.deps.getState();
    const next = backspaceAtCursor(state.input, state.inputCursor);
    this.deps.update({ input: next.text, inputCursor: next.cursor, inputSelection: undefined });
  }

  deleteInput(): void {
    const state = this.deps.getState();
    const next = deleteAtCursor(state.input, state.inputCursor);
    this.deps.update({ input: next.text, inputCursor: next.cursor, inputSelection: undefined });
  }

  submitInput(): void {
    const input = this.deps.getState().input;
    if (!input.trim()) return;
    this.inputHistory.push(input);
    this.historyIndex = -1;
    this.deps.update({ input: '', inputCursor: 0, scrollBack: 0, inputSelection: undefined });
    this.deps.runPrompt(input);
  }

  history(delta: number): void {
    if (!this.inputHistory.length) return;
    if (this.historyIndex === -1) this.historyIndex = this.inputHistory.length;
    this.historyIndex = Math.max(0, Math.min(this.inputHistory.length - 1, this.historyIndex + delta));
    this.setInput(this.inputHistory[this.historyIndex] ?? '');
  }

  setMaxScrollBack(max: number): void {
    const state = this.deps.getState();
    const nextMax = Math.max(0, Math.floor(max));
    const delta = nextMax - state.maxScrollBack;
    // While the user is scrolled up, keep the same content anchored in the
    // viewport as new output arrives. At the bottom (scrollBack 0) we follow.
    let scrollBack = state.scrollBack > 0 && delta !== 0 ? state.scrollBack + delta : state.scrollBack;
    scrollBack = Math.max(0, Math.min(nextMax, scrollBack));
    if (nextMax === state.maxScrollBack && scrollBack === state.scrollBack) return;
    this.deps.update({ maxScrollBack: nextMax, scrollBack });
  }

  scrollTranscript(delta: number): void {
    const state = this.deps.getState();
    const max = state.maxScrollBack;
    this.deps.update({ scrollBack: Math.max(0, Math.min(max, state.scrollBack + delta)) });
  }

  toggleLastOutput(): void {
    const transcript = [...this.deps.getState().transcript];
    for (let i = transcript.length - 1; i >= 0; i--) {
      const item = transcript[i]!;
      if (item.kind === 'host-output') {
        transcript[i] = { ...item, collapsed: !item.collapsed };
        this.deps.update({ transcript });
        return;
      }
    }
    this.deps.notice('No command output blocks to collapse.');
  }

  openPalette(view: PaletteView = 'commands'): void {
    this.deps.update({
      palette: true,
      paletteView: view,
      paletteIndex: 0,
      selection: undefined,
      inputSelection: undefined,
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
    const input = entry.needsArg ? `${entry.command} ` : entry.command;
    this.deps.update({ palette: false, focus: 'input', input, inputCursor: textLength(input) });
  }
}
