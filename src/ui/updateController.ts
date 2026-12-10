import { checkForUpdate, upgrade, type UpdateCheck, type UpgradeOptions } from '../cli/upgrade.js';
import { OPSH_VERSION } from '../config/defaults.js';
import type { UIState, UpdateState, UpgradeDialogState } from './state.js';

export interface UpdateControllerDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  error: (text: string) => void;
  /** Injectable for tests. */
  check?: (version: string, options?: { signal?: AbortSignal }) => Promise<UpdateCheck>;
  install?: (options: UpgradeOptions) => Promise<{ latest: string; updated: boolean; current: string }>;
  currentVersion?: string;
}

/**
 * One launch-time update check and the operator-initiated `/upgrade` flow.
 * The background check only advertises a release in the header. `/upgrade`
 * opens one compact dialog, checks, asks before installing, and reports the
 * result in that same dialog.
 */
export class UpdateController {
  private started = false;
  private runningUpgrade = false;
  private operation?: AbortController;
  private decision?: (accepted: boolean) => void;

  constructor(private readonly deps: UpdateControllerDeps) {}

  private get version(): string {
    return this.deps.currentVersion ?? OPSH_VERSION;
  }

  private currentState(): UpdateState {
    return this.deps.getState().update ?? { status: 'idle', current: this.version };
  }

  private dialog(): UpgradeDialogState | undefined {
    return this.deps.getState().upgradeDialog;
  }

  private show(dialog: UpgradeDialogState): void {
    this.deps.update({ upgradeDialog: dialog });
  }

  private close(): void {
    this.deps.update({ upgradeDialog: undefined });
  }

  private decide(accepted: boolean): void {
    const resolve = this.decision;
    this.decision = undefined;
    resolve?.(accepted);
  }

  /** Start the single launch-time check. The TUI renders without waiting for it. */
  start(enabled: boolean): void {
    if (!enabled || this.started) return;
    this.started = true;
    void this.checkNow();
  }

  /** Abort an in-flight check or install so quitting the TUI stays responsive. */
  stop(): void {
    this.operation?.abort();
    this.operation = undefined;
    if (this.decision) {
      this.decide(false);
      this.close();
    }
  }

  /** Accept or cancel the available update, or close a finished dialog. */
  respond(accepted: boolean): void {
    const dialog = this.dialog();
    if (!dialog) return;
    if (dialog.phase === 'available') {
      this.decide(accepted);
      return;
    }
    if (!accepted) this.dismiss();
  }

  /** Close an informational result. Progress dialogs ignore this. */
  dismiss(): void {
    const phase = this.dialog()?.phase;
    if (phase === 'up-to-date' || phase === 'installed' || phase === 'error') this.close();
  }

  private waitForDecision(): Promise<boolean> {
    return new Promise((resolve) => {
      this.decision = resolve;
    });
  }

  private async checkNow(): Promise<void> {
    if (this.runningUpgrade) return;
    this.operation?.abort();
    const controller = new AbortController();
    this.operation = controller;
    try {
      const check = await this.check(this.version, controller.signal);
      if (controller.signal.aborted || this.runningUpgrade) return;
      if (this.currentState().status === 'installed') return;
      this.deps.update({
        update: {
          status: check.outdated ? 'available' : 'idle',
          current: check.current,
          latest: check.latest,
        },
      });
    } catch {
      // Offline, rate-limited, or a transient GitHub error: keep the header quiet.
    } finally {
      if (this.operation === controller) this.operation = undefined;
    }
  }

  private check(version: string, signal: AbortSignal): Promise<UpdateCheck> {
    return (this.deps.check ?? checkForUpdate)(version, { signal });
  }

  async upgrade(): Promise<void> {
    if (this.runningUpgrade) {
      this.deps.error('An upgrade is already running.');
      return;
    }

    const initial = this.currentState();
    if (initial.status === 'installed' && initial.latest) {
      this.show({ phase: 'installed', current: initial.current, latest: initial.latest });
      return;
    }

    this.runningUpgrade = true;
    this.operation?.abort();
    const controller = new AbortController();
    this.operation = controller;
    let latest = initial.latest;
    let stage: 'check' | 'install' = 'check';
    const captured: string[] = [];
    this.show({ phase: 'checking', current: this.version, ...(latest ? { latest } : {}) });

    try {
      const check = await this.check(this.version, controller.signal);
      if (controller.signal.aborted) return;
      latest = check.latest;

      if (!check.outdated) {
        this.deps.update({
          update: { status: 'idle', current: check.current, latest: check.latest },
        });
        this.show({ phase: 'up-to-date', current: check.current, latest: check.latest });
        return;
      }

      this.deps.update({
        update: { status: 'available', current: check.current, latest: check.latest },
      });
      this.show({ phase: 'available', current: check.current, latest: check.latest });
      const accepted = await this.waitForDecision();
      if (!accepted || controller.signal.aborted) {
        this.close();
        return;
      }

      stage = 'install';
      this.deps.update({
        update: { status: 'installing', current: check.current, latest: check.latest },
      });
      this.show({ phase: 'installing', current: check.current, latest: check.latest });
      const result = await (this.deps.install ?? upgrade)({
        currentVersion: check.current,
        stdio: 'capture',
        signal: controller.signal,
        log: (line) => {
          if (line.trim()) captured.push(line.trim());
        },
      });
      if (controller.signal.aborted) return;

      if (!result.updated) {
        this.deps.update({
          update: { status: 'idle', current: result.current, latest: result.latest },
        });
        this.show({ phase: 'up-to-date', current: result.current, latest: result.latest });
        return;
      }

      this.deps.update({
        update: { status: 'installed', current: check.current, latest: result.latest || latest },
      });
      this.show({ phase: 'installed', current: check.current, latest: result.latest || latest });
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      const detail = captured.slice(-6).join('\n');
      this.deps.update({
        update: {
          status: latest ? 'available' : 'idle',
          current: this.version,
          ...(latest ? { latest } : {}),
        },
      });
      this.show({
        phase: 'error',
        current: this.version,
        ...(latest ? { latest } : {}),
        message: `${stage === 'check' ? 'Could not check for updates' : 'Upgrade failed'}: ${message}${
          detail ? `\n${detail}` : ''
        }`,
      });
    } finally {
      if (this.operation === controller) this.operation = undefined;
      this.runningUpgrade = false;
    }
  }
}
