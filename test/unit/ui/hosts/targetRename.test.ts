import { describe, expect, it } from 'vitest';
import { renameTargetHost } from '../../../../src/ui/hosts/targetRename.js';

describe('renameTargetHost', () => {
  it('swaps the name in a manual target set', () => {
    expect(renameTargetHost('manual', ['web-01', 'db-01'], 'web-01', 'web-02')).toEqual({
      targetHosts: ['web-02', 'db-01'],
    });
  });

  it('rewrites exact, comma-separated, and prefixed target expressions', () => {
    expect(renameTargetHost('web-01', ['web-01'], 'web-01', 'web-02')).toEqual({
      targetExpression: 'web-02',
    });
    expect(renameTargetHost('web-01, db-01', ['web-01', 'db-01'], 'web-01', 'web-02')).toEqual({
      targetExpression: 'web-02, db-01',
    });
    expect(renameTargetHost('name:web-01', ['web-01'], 'web-01', 'web-02')).toEqual({
      targetExpression: 'name:web-02',
    });
    expect(renameTargetHost('host:web-01 AND tag:prod', ['web-01'], 'web-01', 'web-02')).toEqual({
      targetExpression: 'host:web-02 AND tag:prod',
    });
    expect(renameTargetHost('web-01 AND NOT db-01', ['web-01'], 'web-01', 'web-02')).toEqual({
      targetExpression: 'web-02 AND NOT db-01',
    });
  });

  it('leaves tag/group terms and globs alone', () => {
    expect(renameTargetHost('tag:web-01', ['web-01'], 'web-01', 'web-02')).toBeUndefined();
    expect(renameTargetHost('group:web-01', ['web-01'], 'web-01', 'web-02')).toBeUndefined();
    expect(renameTargetHost('web-*', ['web-01'], 'web-01', 'web-02')).toBeUndefined();
    expect(renameTargetHost('all', ['web-01'], 'web-01', 'web-02')).toBeUndefined();
  });

  it('does nothing when the host was not targeted', () => {
    expect(renameTargetHost('manual', ['db-01'], 'web-01', 'web-02')).toBeUndefined();
  });
});
