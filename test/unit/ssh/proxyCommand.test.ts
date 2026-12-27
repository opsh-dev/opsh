import { describe, expect, it } from 'vitest';
import type { HostConfig } from '../../../src/config/types.js';
import { expandProxyCommand } from '../../../src/ssh/proxyCommand.js';
import { resolveProxyJump } from '../../../src/ssh/proxyJump.js';

const bastion: HostConfig = {
  name: 'bastion',
  address: 'i-0abc.example.com',
  port: 2200,
  user: 'ops',
  auth: { type: 'agent' },
  proxyCommand: 'nc %h %p # %r %n 100%%',
  tags: [],
};

describe('expandProxyCommand', () => {
  it('expands the tokens OpenSSH accepts', () => {
    expect(expandProxyCommand(bastion)).toBe('nc i-0abc.example.com 2200 # ops bastion 100%');
    expect(expandProxyCommand({ ...bastion, address: '2001:db8::1', proxyCommand: 'nc %h' })).toBe('nc 2001:db8::1');
  });

  it('refuses unknown tokens', () => {
    expect(() => expandProxyCommand({ ...bastion, proxyCommand: 'nc %x' })).toThrow('unknown token');
    expect(() => expandProxyCommand({ ...bastion, proxyCommand: 'nc %' })).toThrow('unknown token');
  });

  it.each(['$(id)', '`id`', 'a;id', 'a b', 'a|id', 'a&id', "a'b", 'a\nid', '-oProxyCommand=id', '%PATH%', ''])(
    'refuses %j as a value',
    (address) => {
      expect(() => expandProxyCommand({ ...bastion, address })).toThrow('not safe in a shell command');
    },
  );

  it('ignores an unsafe value the command does not use', () => {
    expect(expandProxyCommand({ ...bastion, name: 'My bastion', proxyCommand: 'nc %h %p' })).toContain('nc ');
  });

  it('refuses a user injected through a jump to an inventory host', () => {
    // A project file cannot set proxyCommand, but it can jump through a host that has one.
    const [hop] = resolveProxyJump('$(touch${IFS}x)@bastion', new Map([[bastion.name, bastion]]));
    expect(hop?.proxyCommand).toBe(bastion.proxyCommand);
    expect(() => expandProxyCommand(hop!)).toThrow('not safe in a shell command');
  });
});
