import { describe, expect, it } from 'vitest';
import { resolveTarget, targetCountLabel } from '../../../src/core/target.js';
import { hosts } from '../../support/fixtures.js';

describe('target resolution', () => {
  it('resolves a single host', () => {
    expect(resolveTarget('web-01', hosts).hosts.map((host) => host.name)).toEqual(['web-01']);
  });

  it('resolves a comma-separated list', () => {
    expect(resolveTarget('web-01,db-01', hosts).hosts.map((host) => host.name)).toEqual(['web-01', 'db-01']);
  });

  it('resolves tags with boolean expressions', () => {
    const result = resolveTarget('tag:web AND NOT tag:staging', hosts);
    expect(result.hosts.map((host) => host.name)).toEqual(['web-01', 'web-02']);
  });

  it('resolves groups', () => {
    expect(resolveTarget('group:eu-west', hosts).hosts.map((host) => host.name)).toEqual([
      'web-01',
      'web-02',
      'db-01',
      'bastion',
    ]);
  });

  it('resolves all', () => {
    expect(resolveTarget('all', hosts).hosts).toHaveLength(hosts.length);
  });

  it('supports OR, parentheses, globs, and implicit AND', () => {
    expect(resolveTarget('(tag:web OR tag:db) AND group:eu-west', hosts).hosts.map((host) => host.name)).toEqual([
      'web-01',
      'web-02',
      'db-01',
    ]);
    expect(resolveTarget('name:web-* AND tag:prod', hosts).hosts.map((host) => host.name)).toEqual(['web-01', 'web-02']);
  });

  it('reports missing terms without throwing', () => {
    const result = resolveTarget('web-01,nope', hosts);
    expect(result.hosts.map((host) => host.name)).toEqual(['web-01']);
    expect(result.missingTerms).toEqual(['nope']);
  });

  it('rejects malformed expressions', () => {
    expect(() => resolveTarget('tag:web AND', hosts)).toThrow(/incomplete/);
    expect(() => resolveTarget('(tag:web', hosts)).toThrow(/missing/);
  });

  it('formats the target label', () => {
    expect(targetCountLabel('tag:web', 2, 5)).toContain('2/5');
    expect(targetCountLabel('all', 5, 5)).toContain('all');
  });

  it('shows all when an expression covers every host', () => {
    expect(targetCountLabel('web-01,db-01', 2, 2)).toBe('[target: all 2/2 hosts]');
    expect(targetCountLabel('tag:web', 2, 5)).toBe('[target: 2/5 hosts · tag:web]');
  });
});
