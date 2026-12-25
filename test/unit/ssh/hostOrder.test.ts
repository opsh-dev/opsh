import { describe, expect, it } from 'vitest';
import { ConnectionManager } from '../../../src/ssh/manager.js';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { HostConfig } from '../../../src/config/types.js';
import type { KnownHosts } from '../../../src/ssh/knownHosts.js';

function host(name: string, port: number): HostConfig {
  return {
    name,
    address: '127.0.0.1',
    port,
    user: 'root',
    auth: { type: 'agent' },
    tags: [],
  };
}

function managerFor(hosts: HostConfig[]): ConnectionManager {
  return new ConnectionManager({
    hosts,
    app: DEFAULT_CONFIG.app,
    ssh: DEFAULT_CONFIG.ssh,
    prompts: {
      password: async () => '',
      passphrase: async () => '',
      challenge: async () => '',
    },
    knownHosts: {} as KnownHosts,
  });
}

describe('host edit ordering', () => {
  it('keeps the host in place when its configuration changes', () => {
    const manager = managerFor([host('a', 2201), host('b', 2202), host('c', 2203)]);

    manager.replaceHost('b', { ...host('b', 2222), address: '10.0.0.2' });

    expect(manager.list().map((view) => view.host.name)).toEqual(['a', 'b', 'c']);
    expect(manager.getHost('b')?.address).toBe('10.0.0.2');
    expect(manager.getHost('b')?.port).toBe(2222);
  });

  it('keeps the list position when the host is renamed', () => {
    const manager = managerFor([host('a', 2201), host('b', 2202), host('c', 2203)]);

    manager.replaceHost('b', { ...host('renamed', 2202) });

    expect(manager.list().map((view) => view.host.name)).toEqual(['a', 'renamed', 'c']);
    expect(manager.getHost('b')).toBeUndefined();
    expect(manager.getHost('renamed')).toBeDefined();
  });

  it('leaves other hosts untouched', () => {
    const manager = managerFor([host('a', 2201), host('b', 2202), host('c', 2203)]);

    manager.replaceHost('b', { ...host('b', 2222) });

    expect(manager.getHost('a')?.port).toBe(2201);
    expect(manager.getHost('c')?.port).toBe(2203);
  });
});
