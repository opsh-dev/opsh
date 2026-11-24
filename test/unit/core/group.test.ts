import { describe, expect, it } from 'vitest';
import type { HostConfig } from '../../../src/config/types.js';
import { groupOrder, hostGroup, reorderGroup, UNGROUPED } from '../../../src/core/group.js';

function host(overrides: Partial<HostConfig> = {}): HostConfig {
  return {
    name: 'h',
    address: '127.0.0.1',
    port: 22,
    user: 'dev',
    auth: { type: 'agent' },
    tags: [],
    ...overrides,
  };
}

describe('host group', () => {
  it('prefers the explicit group', () => {
    expect(hostGroup(host({ group: 'db', tags: ['web'] }))).toBe('db');
  });

  it('falls back to the first tag', () => {
    expect(hostGroup(host({ tags: ['web', 'prod'] }))).toBe('web');
  });

  it('uses ungrouped when neither is set', () => {
    expect(hostGroup(host())).toBe(UNGROUPED);
  });

  it('orders persisted groups, host-only groups, then ungrouped', () => {
    const order = groupOrder(
      [host({ group: 'db' }), host({ tags: ['web'] }), host()],
      ['cache'],
    );
    expect(order).toEqual(['cache', 'db', 'web', UNGROUPED]);
  });

  it('moves a group before another or to the end', () => {
    const order = ['web', 'db', 'cache'];

    expect(reorderGroup(order, 'db', 'web')).toEqual(['db', 'web', 'cache']);
    expect(reorderGroup(order, 'web', 'cache')).toEqual(['db', 'cache', 'web']);
    expect(reorderGroup(order, 'cache', 'db')).toEqual(['web', 'cache', 'db']);
    expect(reorderGroup(order, 'web', null)).toEqual(['db', 'cache', 'web']);
    expect(reorderGroup(order, 'web', UNGROUPED)).toEqual(['db', 'cache', 'web']);
    expect(reorderGroup(order, 'missing', 'db')).toEqual(order);
  });
});
