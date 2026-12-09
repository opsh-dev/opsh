import type { HostConfig, TargetPlatform } from '../../src/config/types.js';
import { TargetRuntime, type TargetRuntimeOptions } from '../../src/core/targetRuntime.js';

/** A TargetRuntime with predictable, offline defaults for unit tests. */
export function targetRuntime(
  hosts: HostConfig[],
  overrides: Partial<Omit<TargetRuntimeOptions, 'hosts'>> = {},
): TargetRuntime {
  return new TargetRuntime({
    hosts,
    status: () => 'connected',
    connect: async () => undefined,
    probe: async () => undefined as TargetPlatform | undefined,
    ...overrides,
  });
}
