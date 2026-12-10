import { checkForUpdate, upgrade, type UpdateCheck, type UpgradeOptions } from '../cli/upgrade.js';
import { OPSH_VERSION } from '../config/defaults.js';
import type { Tone } from './format.js';
import type { UIState, UpdateState } from './state.js';

export interface UpdateControllerDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  openReport: (title: string, body: string, subtitle?: string) => void;
  error: (text: string) => void;
  showToast: (text: string, tone: Tone, durationMs: number) => void;
  dismissToast: () => void;
  /** Ask the operator before replacing the running copy. */
  confirm: (current: string, latest: string) => Promise<boolean>;
  /** Injectable for tests. */
  check?: (version: string, options?: { signal?: AbortSignal }) => Promise<UpdateCheck>;
  install?: (options: UpgradeOptions) => Promise<{ latest: string; updated: boolean; current: string }>;
  currentVersion?: string;
}

/**
 * One launch-time update check and the operator-initiated `/upgrade` flow.
 * It never installs from the background check: the header only advertises the
 * newer release, and `/upgrade` asks for confirmation before touching the
 * running binary.
 */
export class UpdateController {
  private started = false;
  private runningUpgrade = false;
  private operation?: AbortController;

  constructor(private readonly deps: UpdateControllerDeps) {}

  private get version(): string {
    return this.deps.currentVersion ?? OPSH_VERSION;
  }

  private currentState(): UpdateState {
    return this.deps.getState().update ?? { status: 'idle', current: this.version };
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
    const initial = this.currentState();
    if (initial.status === 'installed' && initial.latest) {
      this.deps.openReport(
        'opsh upgrade',
        `opsh ${initial.latest} is installed.\n\nRestart opsh to use it.`,
      );
      return;
    }
    if (this.runningUpgrade) {
      this.deps.error('An upgrade is already running.');
      return;
    }

    this.runningUpgrade = true;
    this.operation?.abort();
    const controller = new AbortController();
    this.operation = controller;
    let latest = initial.latest;
    const captured: string[] = [];
    this.deps.showToast('Checking for updates…', 'info', 8_000);

    try {
      const check = await this.check(this.version, controller.signal);
      if (controller.signal.aborted) return;
      latest = check.latest;

      if (!check.outdated) {
        this.deps.update({
          update: { status: 'idle', current: check.current, latest: check.latest },
        });
        this.deps.openReport('opsh upgrade', `opsh ${check.current} is up to date.`);
        return;
      }

      this.deps.update({
        update: { status: 'available', current: check.current, latest: check.latest },
      });
      this.deps.dismissToast();
      const accepted = await this.deps.confirm(check.current, check.latest);
      if (!accepted || controller.signal.aborted) return;

      this.deps.update({
        update: { status: 'installing', current: check.current, latest: check.latest },
      });
      this.deps.showToast(`Upgrading to opsh ${check.latest}…`, 'info', 10_000);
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
        this.deps.openReport('opsh upgrade', `opsh ${result.current} is up to date.`);
        return;
      }

      this.deps.update({
        update: { status: 'installed', current: check.current, latest: result.latest || latest },
      });
      this.deps.openReport(
        'opsh upgrade',
        `opsh ${result.latest} installed.\n\nRestart opsh to use the new version.`,
      );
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
      this.deps.error(`opsh upgrade failed: ${message}${detail ? `\n${detail}` : ''}`);
    } finally {
      this.deps.dismissToast();
      if (this.operation === controller) this.operation = undefined;
      this.runningUpgrade = false;
    }
  }
}
