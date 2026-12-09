import { describe, expect, it, vi } from 'vitest';
import { TargetDetector } from '../../../src/agent/targetDetection.js';
import type { HostConfig, TargetPlatform } from '../../../src/config/types.js';
import { resolveTargetProfile } from '../../../src/core/profile.js';
import { host } from '../../support/fixtures.js';

const context = { taskId: 'task-detect', prompt: 'detect platforms' };

function detector(
  hosts: HostConfig[],
  probe: (name: string, timeoutMs?: number) => Promise<TargetPlatform | undefined>,
  isConnected: (name: string) => boolean = () => true,
): TargetDetector {
  return new TargetDetector(hosts, { probe, isConnected, timeoutMs: 1_000 });
}

describe('auto platform detection', () => {
  it('resolves a connected auto host and derives its shell', async () => {
    const auto = host('win-dc', { platform: 'auto' });
    const probe = vi.fn(async () => 'windows' as const);
    const result = await detector([auto], probe).ensure(['win-dc'], context);

    expect(result.unresolved).toEqual([]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(auto.resolvedPlatform).toBe('windows');
    expect(auto.resolvedShell).toBe('powershell');
    expect(resolveTargetProfile(auto)).toMatchObject({
      resolved: true,
      platform: 'windows',
      shell: 'powershell',
    });
  });

  it('leaves a host unresolved when the probe cannot identify it', async () => {
    const auto = host('edge', { platform: 'auto' });
    const result = await detector([auto], async () => undefined).ensure(['edge'], context);

    expect(result.unresolved).toEqual([
      { host: 'edge', reason: 'the probe did not identify the platform' },
    ]);
    expect(auto.resolvedPlatform).toBeUndefined();
    expect(resolveTargetProfile(auto).resolved).toBe(false);
  });

  it('skips concrete platforms, resolved hosts, and disconnected hosts', async () => {
    const linux = host('web-01');
    const resolved = host('win-01', { platform: 'auto', resolvedPlatform: 'windows' });
    const disconnected = host('offline', { platform: 'auto' });
    const probe = vi.fn(async () => 'linux' as const);
    const result = await detector(
      [linux, resolved, disconnected],
      probe,
      (name) => name !== 'offline',
    ).ensure(['web-01', 'win-01', 'offline'], context);

    expect(result.unresolved).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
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
    const instance = detector([auto], probe);
    const first = instance.ensure(['win-dc'], context);
    const second = instance.ensure(['win-dc'], context);

    release('windows');
    await Promise.all([first, second]);

    expect(probe).toHaveBeenCalledTimes(1);
    expect(auto.resolvedPlatform).toBe('windows');
  });

  it('audits both successful and failed probes', async () => {
    const audit = vi.fn(async () => {});
    const win = host('win-dc', { platform: 'auto' });
    const edge = host('edge', { platform: 'auto' });
    const instance = new TargetDetector([win, edge], {
      isConnected: () => true,
      probe: async (name) => (name === 'win-dc' ? 'windows' : undefined),
      audit,
    });

    await instance.ensure(['win-dc', 'edge'], context);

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
