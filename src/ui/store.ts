import { formatStatus, statusTone, strongerTone, type Tone } from './format.js';
import { initialUIState, type UIState } from './state.js';
import type { CommandOutputSection, TranscriptItem } from './transcript/types.js';

/**
 * Small external store for the UI snapshot. React reads it through
 * `useSyncExternalStore`; the controller and feature modules write it through
 * `update`. Keeping it separate from `AppController` lets the transcript and
 * interaction code depend on state without depending on the whole controller.
 */
export class UIStore {
  private state: UIState;
  private listeners = new Set<() => void>();
  private transcriptCounter = 0;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private toastCounter = 0;
  private notifyTimer?: ReturnType<typeof setTimeout>;
  private lastNotify = 0;

  /** Limit React work to the renderer's frame budget during token streams. */
  private static readonly NOTIFY_MS = 24;

  constructor() {
    this.state = initialUIState();
  }

  getSnapshot = (): UIState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(patch: Partial<UIState>): void {
    this.state = { ...this.state, ...patch };
    this.scheduleNotify();
  }

  /**
   * Notify subscribers at most once per frame. State stays synchronous, so
   * controller reads (and tests) see the latest snapshot immediately.
   */
  private scheduleNotify(): void {
    if (this.notifyTimer) return;
    const elapsed = Date.now() - this.lastNotify;
    if (elapsed >= UIStore.NOTIFY_MS) {
      this.notify();
      return;
    }
    const timer = setTimeout(() => {
      this.notifyTimer = undefined;
      this.notify();
    }, UIStore.NOTIFY_MS - elapsed);
    timer.unref?.();
    this.notifyTimer = timer;
  }

  private notify(): void {
    this.lastNotify = Date.now();
    for (const listener of this.listeners) listener();
  }

  /** Publish a pending coalesced update immediately, for example before exit. */
  flush(): void {
    if (!this.notifyTimer) return;
    clearTimeout(this.notifyTimer);
    this.notifyTimer = undefined;
    this.notify();
  }

  nextTranscriptId(): string {
    return `t${++this.transcriptCounter}`;
  }

  addTranscript(item: TranscriptItem): void {
    this.update({ transcript: [...this.state.transcript, item] });
  }

  notice(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.addTranscript({ id: this.nextTranscriptId(), kind: 'notice', text, at: Date.now(), tone });
  }

  error(text: string): void {
    this.notice(text, 'error');
  }

  /** Add a titled, bordered report for structured command output. */
  report(
    title: string,
    text: string,
    tone: 'info' | 'warn' | 'error' | 'success' = 'info',
    footer?: string,
  ): void {
    this.addTranscript({
      id: this.nextTranscriptId(),
      kind: 'report',
      title,
      text,
      at: Date.now(),
      tone,
      ...(footer ? { footer } : {}),
    });
  }

  /**
   * Fold the transcript items produced by a slash command into one You block.
   * Report titles are dropped because the command line already names the
   * output; footers move below the body.
   */
  finishCommand(command: string, start: number): void {
    const added = this.state.transcript.slice(start);
    if (added.length === 0) return;
    const parts: string[] = [];
    const footers: string[] = [];
    const sections: CommandOutputSection[] = [];
    let tone: Tone = 'info';
    let markdown = false;
    for (const item of added) {
      switch (item.kind) {
        case 'notice':
          parts.push(item.text);
          tone = strongerTone(tone, item.tone ?? 'info');
          sections.push({
            kind: 'notice',
            text: item.text,
            ...(item.tone ? { tone: item.tone } : {}),
          });
          break;
        case 'report':
          parts.push(item.text);
          tone = strongerTone(tone, item.tone ?? 'info');
          if (item.footer) footers.push(item.footer);
          if (item.title === 'Plan') markdown = true;
          sections.push({
            kind: 'report',
            title: item.title,
            text: item.text,
            ...(item.tone ? { tone: item.tone } : {}),
            format: item.title === 'Plan' ? 'markdown' : 'text',
          });
          break;
        case 'plan':
          parts.push(item.text);
          tone = strongerTone(tone, statusTone(item.status));
          footers.push(`Status: ${formatStatus(item.status)}`);
          markdown = true;
          sections.push({ kind: 'plan', text: item.text, status: item.status });
          break;
        case 'audit':
          parts.push(item.text);
          sections.push({ kind: 'text', text: item.text });
          break;
        case 'summary':
          parts.push(item.text);
          tone = strongerTone(tone, statusTone(item.status));
          sections.push({ kind: 'text', text: item.text });
          break;
        default:
          return;
      }
    }
    if (parts.length === 0) return;
    const text = parts.join('\n');
    const footer = footers.join('\n');
    const block: TranscriptItem = {
      id: this.nextTranscriptId(),
      kind: 'command',
      command,
      text,
      at: Date.now(),
      tone,
      ...(footer ? { footer } : {}),
      ...(markdown ? { format: 'markdown' } : {}),
      sections,
    };
    const before = this.state.transcript.slice(0, start);
    const after = this.state.transcript.slice(start + added.length);
    this.update({ transcript: [...before, block, ...after] });
  }

  /** Show a temporary top-right notification that does not enter the transcript. */
  showToast(text: string, tone: Tone = 'info', durationMs = 3000): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    const id = ++this.toastCounter;
    this.update({ toast: { id, text, tone, at: Date.now() } });
    const timer = setTimeout(() => {
      if (this.state.toast?.id !== id) return;
      this.toastTimer = undefined;
      this.update({ toast: undefined });
    }, Math.max(250, durationMs));
    timer.unref?.();
    this.toastTimer = timer;
  }

  dismissToast(): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    if (this.state.toast) this.update({ toast: undefined });
  }
}
