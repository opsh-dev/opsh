import { describe, expect, it } from 'vitest';
import {
  APPROVAL_MODES,
  APPROVAL_MODE_ORDER,
  isApprovalMode,
} from '../../../src/safety/modes.js';

describe('approval modes', () => {
  it('defines exactly plan and build', () => {
    expect(Object.keys(APPROVAL_MODES)).toEqual(['plan', 'build']);
    expect(APPROVAL_MODE_ORDER).toEqual(['plan', 'build']);
  });

  it('makes each mode own approval, write, target, and plan behavior', () => {
    expect(APPROVAL_MODES.plan).toMatchObject({
      readOnly: true,
      writeApproval: 'block',
      multiHostConfirmation: false,
      planFirst: false,
    });
    expect(APPROVAL_MODES.build).toMatchObject({
      readOnly: false,
      writeApproval: 'ask',
      multiHostConfirmation: true,
      planFirst: true,
    });
  });

  it('recognizes only plan and build', () => {
    expect(isApprovalMode('plan')).toBe(true);
    expect(isApprovalMode('build')).toBe(true);
    for (const old of ['read-only', 'standard', 'trusted', 'unsafe', 'strict', 'balanced', 'yolo']) {
      expect(isApprovalMode(old)).toBe(false);
    }
    expect(isApprovalMode('toString')).toBe(false);
  });
});
