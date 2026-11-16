import { copyToClipboard, type OscClipboardWriter } from './clipboard.js';
import { inputOffsetAt } from './input.js';
import type { MouseEvent } from './mouse.js';
import type { InputView, TranscriptView, UIState } from './state.js';
import {
  extractSelection,
  extractTextSelection,
  type SelectionPoint,
  type SelectionRange,
} from './selection.js';

export interface SelectionDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  showToast: (text: string, tone: 'info' | 'warn' | 'error' | 'success', durationMs?: number) => void;
}

/**
 * Mouse selection is handled inside the transcript and prompt so copying uses
 * logical text, not the wrapped terminal grid. Shift-drag is deliberately left
 * alone so terminals can provide their native selection as a fallback.
 */
export class SelectionController {
  private transcriptView?: TranscriptView;
  private inputView?: InputView;
  private clipboardWriter?: OscClipboardWriter;

  constructor(private readonly deps: SelectionDeps) {}

  /** The renderer publishes its current geometry for mouse hit testing. */
  setTranscriptView(view: TranscriptView): void {
    this.transcriptView = view;
  }

  setInputView(view: InputView): void {
    this.inputView = view;
  }

  /** Route OSC 52 through the renderer so it cannot interleave with a frame. */
  setClipboardWriter(writer: OscClipboardWriter | undefined): void {
    this.clipboardWriter = writer;
  }

  clear(): void {
    const state = this.deps.getState();
    if (!state.selection && !state.inputSelection) return;
    this.deps.update({ selection: undefined, inputSelection: undefined });
  }

  handle(event: MouseEvent): void {
    const state = this.deps.getState();
    if (event.action === 'wheel' || event.shift) return;
    if (state.interaction || state.palette) return;
    const view = this.transcriptView;
    const input = this.inputView;

    if (event.action === 'press') {
      if (event.button !== 'left') return;
      const offset = input ? this.inputOffsetFromEvent(event, input, state.input) : undefined;
      if (offset !== undefined) {
        this.deps.update({
          focus: 'input',
          inputCursor: offset,
          inputSelection: { anchor: offset, focus: offset },
          selection: undefined,
        });
        return;
      }
      const point = view ? this.pointFromEvent(event, view) : undefined;
      if (!point) {
        this.clear();
        return;
      }
      this.deps.update({ selection: { anchor: point, focus: point }, inputSelection: undefined });
      return;
    }

    const inputSelection = state.inputSelection;
    if (inputSelection && input) {
      if (event.action === 'drag') {
        if (event.button !== 'left' && event.button !== 'none') return;
        const offset = this.clampInputOffset(event, input, state.input);
        if (offset === undefined || offset === inputSelection.focus) return;
        this.deps.update({
          inputSelection: { ...inputSelection, focus: offset },
          inputCursor: offset,
        });
        return;
      }
      if (event.action === 'release') {
        const offset = this.clampInputOffset(event, input, state.input) ?? inputSelection.focus;
        const range = { anchor: inputSelection.anchor, focus: offset };
        const text = extractTextSelection(state.input, range);
        if (!text.trim()) {
          this.deps.update({ inputSelection: undefined, inputCursor: offset });
          return;
        }
        // Keep the highlight after copying. A later press/release without a
        // drag (a click) clears it.
        this.deps.update({
          inputSelection: { anchor: inputSelection.anchor, focus: offset },
          inputCursor: offset,
        });
        this.copyText(text);
        return;
      }
    }

    const selection = state.selection;
    if (!selection || !view) return;

    if (event.action === 'drag') {
      if (event.button !== 'left' && event.button !== 'none') return;
      const point = this.clampPoint(event, view);
      if (
        !point ||
        (point.line === selection.focus.line && point.column === selection.focus.column)
      ) {
        return;
      }
      this.deps.update({ selection: { ...selection, focus: point } });
      return;
    }

    if (event.action === 'release') {
      const point = this.clampPoint(event, view) ?? selection.focus;
      const range: SelectionRange = { anchor: selection.anchor, focus: point };
      const text = extractSelection(view.lines, range);
      if (!text.trim()) {
        this.deps.update({ selection: undefined });
        return;
      }
      // Keep the highlight after copying. A later press/release without a
      // drag (a click) clears it.
      this.deps.update({ selection: { anchor: selection.anchor, focus: point } });
      this.copyText(text);
    }
  }

  private pointFromEvent(event: MouseEvent, view: TranscriptView): SelectionPoint | undefined {
    const row = event.y - 1;
    const termColumn = event.x - 1;
    if (row < view.top || row >= view.top + view.height) return undefined;
    if (termColumn < view.left || termColumn >= view.left + view.width) return undefined;
    const line = view.topLine + (row - view.top);
    if (line < 0 || line >= view.lines.length) return undefined;
    const column = Math.max(0, Math.min(view.width, termColumn - view.left - 1));
    return { line, column };
  }

  private clampPoint(event: MouseEvent, view: TranscriptView): SelectionPoint | undefined {
    if (view.lines.length === 0) return undefined;
    const row = Math.max(view.top, Math.min(view.top + view.height - 1, event.y - 1));
    const line = Math.max(
      0,
      Math.min(view.lines.length - 1, view.topLine + (row - view.top)),
    );
    const column = Math.max(0, Math.min(view.width, event.x - 1 - view.left - 1));
    return { line, column };
  }

  private inputOffsetFromEvent(
    event: MouseEvent,
    view: InputView,
    input: string,
  ): number | undefined {
    const row = event.y - 1;
    const termColumn = event.x - 1;
    const line = row - view.top;
    if (line < 0 || line >= view.lines) return undefined;
    if (termColumn < view.left || termColumn >= view.left + view.width + 3) return undefined;
    const column = Math.max(0, Math.min(view.width, termColumn - view.left - 3));
    return inputOffsetAt(input, view.width, view.startLine + line, column);
  }

  private clampInputOffset(
    event: MouseEvent,
    view: InputView,
    input: string,
  ): number | undefined {
    if (view.lines <= 0) return undefined;
    const row = Math.max(view.top, Math.min(view.top + view.lines - 1, event.y - 1));
    const line = row - view.top;
    const column = Math.max(0, Math.min(view.width, event.x - 1 - view.left - 3));
    return inputOffsetAt(input, view.width, view.startLine + line, column);
  }

  /** Copy text selected by OpenTUI's native selection. */
  copy(text: string): void {
    this.copyText(text);
  }

  private copyText(text: string): void {
    if (!text.trim()) return;
    void copyToClipboard(text, this.clipboardWriter).then(
      () => this.deps.showToast('Copied to clipboard', 'success'),
      (error) =>
        this.deps.showToast(`Clipboard copy failed: ${(error as Error).message}`, 'error', 5000),
    );
  }
}
