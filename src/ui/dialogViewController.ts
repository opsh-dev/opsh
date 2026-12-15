import type { UiStateDeps } from './controllerDeps.js';

export interface DialogViewDeps extends UiStateDeps {
  copySelection: (text: string) => void;
  cancelBtw: () => void;
}

/** Scroll, copy, and close state for the floating btw/report/upgrade dialogs. */
export class DialogViewController {
  constructor(private readonly deps: DialogViewDeps) {}

  closeBtw(): void {
    this.deps.cancelBtw();
  }

  copyBtw(): void {
    const answer = this.deps.getState().btw?.answer;
    if (answer?.trim()) this.deps.copySelection(answer);
  }

  setBtwScroll(offset: number): void {
    const btw = this.deps.getState().btw;
    if (!btw) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if ((btw.scroll ?? 0) === scroll) return;
    this.deps.update({ btw: { ...btw, scroll } });
  }

  scrollBtw(delta: number): void {
    const btw = this.deps.getState().btw;
    if (!btw) return;
    this.setBtwScroll((btw.scroll ?? 0) + delta);
  }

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

  closeReport(): void {
    this.deps.update({ report: undefined });
  }

  copyReport(): void {
    const body = this.deps.getState().report?.body;
    if (body?.trim()) this.deps.copySelection(body);
  }

  setReportScroll(offset: number): void {
    const report = this.deps.getState().report;
    if (!report) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if ((report.scroll ?? 0) === scroll) return;
    this.deps.update({ report: { ...report, scroll } });
  }

  scrollReport(delta: number): void {
    const report = this.deps.getState().report;
    if (!report) return;
    this.setReportScroll((report.scroll ?? 0) + delta);
  }

  setUpgradeScroll(offset: number): void {
    const dialog = this.deps.getState().upgradeDialog;
    if (!dialog) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if (scroll === dialog.scroll) return;
    this.deps.update({ upgradeDialog: { ...dialog, scroll } });
  }

  scrollUpgrade(delta: number): void {
    const dialog = this.deps.getState().upgradeDialog;
    if (!dialog) return;
    this.setUpgradeScroll((dialog.scroll ?? 0) + delta);
  }
}
