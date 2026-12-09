import type { HostConfig, TargetPlatform } from '../config/types.js';
import type { ConnectionStatus } from './types.js';
import { resolveTargetProfile, type ResolvedTarget, type TargetProfile } from './profile.js';

export interface TargetDetectionFailure {
  host: string;
  reason: string;
}

export interface TargetDetectionResult {
  /** Connected auto hosts whose platform could not be detected. */
  unresolved: TargetDetectionFailure[];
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

export function detectionFailureMessage(failures: readonly TargetDetectionFailure[]): string {
  const list = failures.map((failure) => `${failure.host} (${failure.reason})`).join(', ');
  return `Could not detect the platform of ${list}. Set platform/shell in the host inventory or run "opsh hosts detect <host>".`;
}

export interface TargetRuntimeOptions {
  hosts: HostConfig[];
  status: (host: string) => ConnectionStatus;
  connect: (host: string, signal?: AbortSignal) => Promise<void>;
  probe: (host: string, timeoutMs?: number) => Promise<TargetPlatform | undefined>;
  audit?: (result: TargetDetectionAuditResult, context: TargetDetectionContext) => Promise<void>;
  detectionTimeoutMs?: number;
}

/**
 * The single source of truth for target profiles during a session. It owns the
 * host inventory, connection status, prepared connections, and the in-memory
 * result of `platform: auto` detection. Detection state never touches the
 * persisted HostConfig.
 */
export class TargetRuntime {
  private readonly resolved = new Map<
    string,
    { host: HostConfig; platform: TargetPlatform }
  >();
  private readonly inflight = new Map<string, Promise<TargetDetectionFailure | undefined>>();

  constructor(private readonly options: TargetRuntimeOptions) {}

  get hosts(): HostConfig[] {
    return this.options.hosts;
  }

  host(name: string): HostConfig | undefined {
    return this.options.hosts.find((host) => host.name === name);
  }

  status(name: string): ConnectionStatus {
    return this.options.status(name);
  }

  /** Resolve the effective profile, including a cached auto-detection result. */
  profile(name: string): TargetProfile {
    const host = this.host(name);
    const resolved = host ? this.resolvedFor(host) : undefined;
    return resolveTargetProfile(host, resolved);
  }

  needsDetection(name: string): boolean {
    const host = this.host(name);
    return host?.platform === 'auto' && this.resolvedFor(host) === undefined;
  }

  /** Connect target hosts that are not already connected. Idempotent per host. */
  async ensureConnected(hostNames: readonly string[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const pending = hostNames.filter((name) => this.status(name) !== 'connected');
    if (pending.length === 0) return;
    await Promise.allSettled(pending.map((name) => this.options.connect(name, signal)));
  }

  /** Probe connected `platform: auto` hosts that have not been resolved yet. */
  async detect(
    hostNames: readonly string[],
    context: TargetDetectionContext,
    signal?: AbortSignal,
  ): Promise<TargetDetectionResult> {
    if (signal?.aborted) return { unresolved: [] };
    const targets = hostNames
      .map((name) => this.host(name))
      .filter(
        (host): host is HostConfig =>
          host?.platform === 'auto' &&
          this.resolvedFor(host) === undefined &&
          this.status(host.name) === 'connected',
      );
    const outcomes = await Promise.all(targets.map((host) => this.detectHost(host, context, signal)));
    return {
      unresolved: outcomes.filter(
        (outcome): outcome is TargetDetectionFailure => outcome !== undefined,
      ),
    };
  }

  /** Connect pending targets, then detect every connected auto host. */
  async prepare(
    hostNames: readonly string[],
    context: TargetDetectionContext,
    signal?: AbortSignal,
  ): Promise<TargetDetectionResult> {
    await this.ensureConnected(hostNames, signal);
    return this.detect(hostNames, context, signal);
  }

  /** Detection is tied to the host object; editing or replacing the host invalidates it. */
  private resolvedFor(host: HostConfig): ResolvedTarget | undefined {
    const resolved = this.resolved.get(host.name);
    return resolved?.host === host ? { platform: resolved.platform } : undefined;
  }

  private detectHost(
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
        const platform = await this.options.probe(host.name, this.options.detectionTimeoutMs ?? 5_000);
        if (!platform) {
          const reason = 'the probe did not identify the platform';
          await this.audit(host.name, undefined, reason, started, context);
          return { host: host.name, reason };
        }
        this.resolved.set(host.name, { host, platform });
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
