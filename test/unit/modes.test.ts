import { describe, expect, it } from 'vitest';
import { APPROVAL_MODES, isApprovalMode } from '../../src/safety/modes.js';

describe('approval modes', () => {
  it('exposes strict, balanced, trusted, and yolo presets', () => {
    expect(Object.keys(APPROVAL_MODES)).toEqual(['strict', 'balanced', 'trusted', 'yolo']);
    expect(APPROVAL_MODES.strict.profile).toBe('strict');
    expect(APPROVAL_MODES.balanced.profile).toBe('balanced');
    expect(APPROVAL_MODES.trusted.profile).toBe('trusted');
    expect(APPROVAL_MODES.yolo.profile).toBe('yolo');
  });

  it('controls target confirmation and planning per mode', () => {
    expect(APPROVAL_MODES.strict).toMatchObject({ confirmMultiHost: true, planFirst: true });
    expect(APPROVAL_MODES.balanced).toMatchObject({ confirmMultiHost: true, planFirst: true });
    expect(APPROVAL_MODES.trusted).toMatchObject({ confirmMultiHost: false, planFirst: false });
    expect(APPROVAL_MODES.yolo).toMatchObject({ confirmMultiHost: false, planFirst: false });
  });

  it('recognizes only the four selectable modes', () => {
    expect(isApprovalMode('strict')).toBe(true);
    expect(isApprovalMode('balanced')).toBe(true);
    expect(isApprovalMode('trusted')).toBe(true);
    expect(isApprovalMode('yolo')).toBe(true);
    expect(isApprovalMode('read-only')).toBe(false);
    expect(isApprovalMode('auto')).toBe(false);
  });
});
