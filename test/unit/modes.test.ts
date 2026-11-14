import { describe, expect, it } from 'vitest';
import { APPROVAL_MODES, isApprovalMode } from '../../src/safety/modes.js';

describe('approval modes', () => {
  it('exposes strict, balanced, and trusted presets', () => {
    expect(Object.keys(APPROVAL_MODES)).toEqual(['strict', 'balanced', 'trusted']);
    expect(APPROVAL_MODES.strict.profile).toBe('strict');
    expect(APPROVAL_MODES.balanced.profile).toBe('balanced');
    expect(APPROVAL_MODES.trusted.profile).toBe('trusted');
  });

  it('controls target confirmation and planning per mode', () => {
    expect(APPROVAL_MODES.strict).toMatchObject({ confirmMultiHost: true, planFirst: true });
    expect(APPROVAL_MODES.balanced).toMatchObject({ confirmMultiHost: true, planFirst: true });
    expect(APPROVAL_MODES.trusted).toMatchObject({ confirmMultiHost: false, planFirst: false });
  });

  it('recognizes only the three selectable modes', () => {
    expect(isApprovalMode('strict')).toBe(true);
    expect(isApprovalMode('balanced')).toBe(true);
    expect(isApprovalMode('trusted')).toBe(true);
    expect(isApprovalMode('read-only')).toBe(false);
    expect(isApprovalMode('auto')).toBe(false);
  });
});
