import { describe, expect, it, vi } from 'vitest';
import type { HostConfig, TargetPlatform } from '../../../src/config/types.js';
import { TargetRuntime } from '../../../src/core/targetRuntime.js';
import { host } from '../../support/fixtures.js';

const context = { taskId: 'task-detect', prompt: 'detect platforms' };

function runtime(
  hosts: HostConfig[],
  probe: (name: string, timeoutMs?: number) => Promise<TargetPlatform | undefined>,
  status: (name: string) => 'connected' | 'disconnected' = () => 'connected',
): TargetRuntime {
  return new TargetRuntime({
    hosts,
    probe,
    status,
    connect: async () => undefined,
    detectionTimeoutMs: 1_000,
  });
}

describe('auto platform detection', () => {
  it('resolves a connected auto host and derives its shell', async () => {
    const auto = host('win-dc', { platform: 'auto' });
    const probe = vi.fn(async () => 'windows' as const);
    const targets = runtime([auto], probe);
    const result = await targets.detect(['win-dc'], context);

    expect(result.unresolved).toEqual([]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(targets.profile('win-dc')).toMatchObject({
      resolved: true,
      platform: 'windows',
      shell: 'powershell',
    });
    // Detection is session state, not a mutation of the persisted host.
    expect(auto.platform).toBe('auto');
  });

  it('leaves a host unresolved when the probe cannot identify it', async () => {
    const auto = host('edge', { platform: 'auto' });
    const targets = runtime([auto], async () => undefined);
    const result = await targets.detect(['edge'], context);

    expect(result.unresolved).toEqual([
      { host: 'edge', reason: 'the probe did not identify the platform' },
    ]);
    expect(targets.profile('edge').resolved).toBe(false);
  });

  it('skips concrete platforms, resolved hosts, and disconnected hosts', async () => {
    const linux = host('web-01');
    const resolved = host('win-01', { platform: 'auto' });
    const disconnected = host('offline', { platform: 'auto' });
    const probe = vi.fn(async () => 'linux' as const);
    const targets = runtime(
      [linux, resolved, disconnected],
      probe,
      (name) => (name === 'offline' ? 'disconnected' : 'connected'),
    );
    await targets.detect(['win-01'], context);
    const result = await targets.detect(['web-01', 'win-01', 'offline'], context);

    expect(result.unresolved).toEqual([]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent detection for the same host', async () => {
    const auto = host('win-dc', { platform: 'auto' });
    let release!: (platform: TargetPlatform) => void;
    const probe = vi.fn(
      () =>
        new Promise<TargetPlatform | undefined>((resolve) => {
          release = resolve;
        }),
    );
    const targets = runtime([auto], probe);
    const first = targets.detect(['win-dc'], context);
    const second = targets.detect(['win-dc'], context);

    release('windows');
    await Promise.all([first, second]);

    expect(probe).toHaveBeenCalledTimes(1);
    expect(targets.profile('win-dc')).toMatchObject({
      resolved: true,
      platform: 'windows',
      shell: 'powershell',
    });
  });

  it('invalidates detection when the persisted host object is replaced', async () => {
    const hosts = [host('win-dc', { platform: 'auto' })];
    const targets = runtime(hosts, async () => 'windows');
    await targets.detect(['win-dc'], context);
    expect(targets.profile('win-dc').resolved).toBe(true);

    hosts[0] = host('win-dc', { platform: 'auto', address: '10.0.0.99' });

    expect(targets.needsDetection('win-dc')).toBe(true);
    expect(targets.profile('win-dc').resolved).toBe(false);
  });

  it('audits both successful and failed probes', async () => {
    const audit = vi.fn(async () => {});
    const win = host('win-dc', { platform: 'auto' });
    const edge = host('edge', { platform: 'auto' });
    const targets = new TargetRuntime({
      hosts: [win, edge],
      status: () => 'connected',
      connect: async () => undefined,
      probe: async (name) => (name === 'win-dc' ? 'windows' : undefined),
      audit,
    });

    await targets.detect(['win-dc', 'edge'], context);

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'win-dc', platform: 'windows' }),
      context,
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'edge',
        reason: 'the probe did not identify the platform',
      }),
      context,
    );
  });
});
