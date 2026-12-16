import type { UiStateDeps } from './controllerDeps.js';
import type { UIState } from './state.js';

export interface DialogViewDeps extends UiStateDeps {
  copySelection: (text: string) => void;
  cancelBtw: () => void;
}

/** Floating dialogs with one scrolled body, named by their state field. */
export type ScrollDialog = 'btw' | 'report' | 'upgradeDialog';

/** Scroll, copy, and close state for the floating btw/report/upgrade dialogs. */
export class DialogViewController {
  constructor(private readonly deps: DialogViewDeps) {}

  openReport(title: string, body: string, subtitle?: string): void {
    this.deps.update({
      report: {
        title,
        body,
        ...(subtitle ? { subtitle } : {}),
        scroll: 0,
      },
    });
  }

  close(dialog: 'btw' | 'report'): void {
    if (dialog === 'btw') this.deps.cancelBtw();
    else this.deps.update({ report: undefined });
  }

  copy(dialog: 'btw' | 'report'): void {
    const { btw, report } = this.deps.getState();
    const text = dialog === 'btw' ? btw?.answer : report?.body;
    if (text?.trim()) this.deps.copySelection(text);
  }

  setScroll(dialog: ScrollDialog, offset: number): void {
    const view = this.deps.getState()[dialog];
    if (!view) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if ((view.scroll ?? 0) === scroll) return;
    const patch: Partial<UIState> = { [dialog]: { ...view, scroll } };
    this.deps.update(patch);
  }

  scrollBy(dialog: ScrollDialog, delta: number): void {
    this.setScroll(dialog, (this.deps.getState()[dialog]?.scroll ?? 0) + delta);
  }
}
