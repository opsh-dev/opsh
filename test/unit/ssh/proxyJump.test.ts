import os from 'node:os';
import { describe, expect, it } from 'vitest';
import type { HostConfig } from '../../../src/config/types.js';
import { resolveProxyJump } from '../../../src/ssh/proxyJump.js';

const bastion: HostConfig = {
  name: 'bastion',
  address: '10.0.0.1',
  port: 2200,
  user: 'jump',
  auth: { type: 'key', keyPath: '~/.ssh/jump' },
  tags: [],
};
const inventory = new Map([[bastion.name, bastion]]);
const me = os.userInfo().username;

describe('resolveProxyJump', () => {
  it('uses an inventory host as is', () => {
    expect(resolveProxyJump('bastion', inventory)).toEqual([bastion]);
  });

  it('applies an explicit user and port on top of an inventory host', () => {
    expect(resolveProxyJump('ops@bastion:2222', inventory)).toEqual([
      { ...bastion, name: 'ops@bastion:2222', user: 'ops', port: 2222 },
    ]);
    expect(resolveProxyJump('ops@bastion', inventory)[0]).toMatchObject({ user: 'ops', port: 2200 });
  });

  it('keeps every hop in order', () => {
    const hops = resolveProxyJump('ops@b1:2222, bastion,b2', inventory);
    expect(hops.map(({ user, address, port }) => [user, address, port])).toEqual([
      ['ops', 'b1', 2222],
      ['jump', '10.0.0.1', 2200],
      [me, 'b2', 22],
    ]);
  });

  it('accepts ssh:// URIs and IPv6 addresses', () => {
    const hops = resolveProxyJump('ssh://ops@b1:2222,ops@[2001:db8::1]:2222,[2001:db8::2]', inventory);
    expect(hops.map(({ user, address, port }) => [user, address, port])).toEqual([
      ['ops', 'b1', 2222],
      ['ops', '2001:db8::1', 2222],
      [me, '2001:db8::2', 22],
    ]);
  });
});
