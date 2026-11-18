import { describe, expect, it } from 'vitest';
import {
  APPROVAL_MODES,
  VISIBLE_APPROVAL_MODES,
  isApprovalMode,
  isVisibleApprovalMode,
} from '../../src/safety/modes.js';

describe('approval modes', () => {
  it('defines the four selectable modes', () => {
    expect(Object.keys(APPROVAL_MODES)).toEqual([
      'read-only',
      'standard',
      'trusted',
      'unsafe',
    ]);
    expect(VISIBLE_APPROVAL_MODES).toEqual([
      'read-only',
      'standard',
      'trusted',
      'unsafe',
    ]);
  });

  it('makes each mode own approval, write, target, and plan behavior', () => {
    expect(APPROVAL_MODES['read-only']).toMatchObject({
      ask: 'modifications',
      readOnly: true,
      writeApproval: 'block',
      multiHostConfirmation: false,
      planFirst: false,
    });
    expect(APPROVAL_MODES.standard).toMatchObject({
      ask: 'modifications',
      readOnly: false,
      writeApproval: 'ask',
      multiHostConfirmation: true,
      planFirst: true,
    });
    expect(APPROVAL_MODES.trusted).toMatchObject({
      ask: 'destructive',
      readOnly: false,
      writeApproval: 'ask',
      multiHostConfirmation: true,
      planFirst: false,
    });
    expect(APPROVAL_MODES.unsafe).toMatchObject({
      ask: 'none',
      readOnly: false,
      writeApproval: 'auto',
      multiHostConfirmation: false,
      planFirst: false,
    });
  });

  it('recognizes only the four modes', () => {
    expect(isApprovalMode('standard')).toBe(true);
    expect(isApprovalMode('strict')).toBe(false);
    expect(isVisibleApprovalMode('standard')).toBe(true);
    expect(isVisibleApprovalMode('strict')).toBe(false);
    expect(isVisibleApprovalMode('auto')).toBe(false);
  });
});
