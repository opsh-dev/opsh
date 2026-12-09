import type { HostConfig, TargetPlatform } from '../config/types.js';
import { defaultShellFor } from '../core/profile.js';

export interface TargetDetectionFailure {
  host: string;
  reason: string;
}

export interface TargetDetectionResult {
  /** Connected auto hosts whose platform could not be detected. */
  unresolved: TargetDetectionFailure[];
}

export function detectionFailureMessage(failures: readonly TargetDetectionFailure[]): string {
  const list = failures.map((failure) => `${failure.host} (${failure.reason})`).join(', ');
  return `Could not detect the platform of ${list}. Set platform/shell in the host inventory or run "opsh hosts detect <host>".`;
}

export interface TargetDetectionContext {
  taskId: string;
  prompt: string;
}

export interface TargetDetectionAuditResult {
  host: string;
  platform?: TargetPlatform;
  reason?: string;
  durationMs: number;
}

export interface TargetDetectionOptions {
  /** Only connected hosts are probed; disconnected hosts are skipped as usual. */
  isConnected: (host: string) => boolean;
  probe: (host: string, timeoutMs?: number) => Promise<TargetPlatform | undefined>;
  audit?: (result: TargetDetectionAuditResult, context: TargetDetectionContext) => Promise<void>;
  timeoutMs?: number;
}

/**
 * Resolve `platform: auto` hosts once per session. Detection runs after a host
 * is connected and before a task classifies commands or builds its prompt.
 * A failed detection leaves the host unresolved, which the engine treats as a
 * closed gate rather than falling back to Linux.
 */
export class TargetDetector {
  private readonly inflight = new Map<string, Promise<TargetDetectionFailure | undefined>>();

  constructor(
    private readonly hosts: readonly HostConfig[],
    private readonly options: TargetDetectionOptions,
  ) {}

  async ensure(
    hostNames: readonly string[],
    context: TargetDetectionContext,
    signal?: AbortSignal,
  ): Promise<TargetDetectionResult> {
    if (signal?.aborted) return { unresolved: [] };
    const targets = hostNames
      .map((name) => this.hosts.find((host) => host.name === name))
      .filter(
        (host): host is HostConfig =>
          host?.platform === 'auto' &&
          host.resolvedPlatform === undefined &&
          this.options.isConnected(host.name),
      );
    const outcomes = await Promise.all(targets.map((host) => this.detect(host, context, signal)));
    return {
      unresolved: outcomes.filter((outcome): outcome is TargetDetectionFailure => outcome !== undefined),
    };
  }

  private detect(
    host: HostConfig,
    context: TargetDetectionContext,
    signal?: AbortSignal,
  ): Promise<TargetDetectionFailure | undefined> {
    const existing = this.inflight.get(host.name);
    if (existing) return existing;

    const started = Date.now();
    const promise = (async (): Promise<TargetDetectionFailure | undefined> => {
      try {
        if (signal?.aborted) return { host: host.name, reason: 'cancelled' };
        const platform = await this.options.probe(host.name, this.options.timeoutMs ?? 5_000);
        if (!platform) {
          const reason = 'the probe did not identify the platform';
          await this.audit(host.name, undefined, reason, started, context);
          return { host: host.name, reason };
        }
        host.resolvedPlatform = platform;
        if (!host.shell) host.resolvedShell = defaultShellFor(platform);
        await this.audit(host.name, platform, undefined, started, context);
        return undefined;
      } catch (error) {
        const reason = (error as Error).message;
        await this.audit(host.name, undefined, reason, started, context);
        return { host: host.name, reason };
      } finally {
        this.inflight.delete(host.name);
      }
    })();

    this.inflight.set(host.name, promise);
    return promise;
  }

  private async audit(
    host: string,
    platform: TargetPlatform | undefined,
    reason: string | undefined,
    started: number,
    context: TargetDetectionContext,
  ): Promise<void> {
    if (!this.options.audit) return;
    try {
      await this.options.audit(
        {
          host,
          ...(platform ? { platform } : {}),
          ...(reason ? { reason } : {}),
          durationMs: Date.now() - started,
        },
        context,
      );
    } catch {
      // Detection must not fail because the audit sink is unavailable.
    }
  }
}
