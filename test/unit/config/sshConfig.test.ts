import { describe, expect, it } from 'vitest';
import { parseSshConfig } from '../../../src/config/sshConfig.js';

describe('ssh config parsing', () => {
  it('parses host aliases and ignores wildcards when importing', () => {
    const blocks = parseSshConfig(`
Host web-01
  HostName 10.0.0.5
  User deploy
  Port 2222
  IdentityFile ~/.ssh/id_web
  ProxyJump bastion

Host *.internal
  User root
`);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]?.patterns).toEqual(['web-01']);
    expect(blocks[1]?.options.get('hostname')).toEqual(['10.0.0.5']);
    expect(blocks[2]?.patterns).toEqual(['*.internal']);
  });
});
