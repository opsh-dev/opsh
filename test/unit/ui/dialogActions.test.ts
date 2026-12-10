import { describe, expect, it } from 'vitest';
import {
  actionsText,
  dialogActionsWidth,
  fitDialogActions,
  type DialogAction,
} from '../../../src/ui/dialogActions.js';

function action(label: string, key?: string): DialogAction {
  return { label, ...(key ? { key } : {}) };
}

describe('dialog actions', () => {
  it('formats actions with their keyboard key', () => {
    expect(actionsText([action('copy', 'c'), action('approve', 'y')])).toBe(
      'copy c · approve y',
    );
  });

  it('drops secondary actions before primary actions when narrow', () => {
    const fitted = fitDialogActions(
      {
        secondary: [action('edit', 'e'), action('deny', 'n')],
        primary: [action('approve', 'y')],
      },
      24,
    );
    expect(fitted.secondary?.map((item) => item.label)).toEqual(['edit']);
    expect(fitted.primary?.map((item) => item.label)).toEqual(['approve']);
  });

  it('keeps the primary action even when it alone overflows', () => {
    const fitted = fitDialogActions({ primary: [action('approve', 'y')] }, 1);
    expect(fitted.primary?.map((item) => item.label)).toEqual(['approve']);
    expect(fitted.secondary).toBeUndefined();
  });

  it('measures both action groups for menu sizing', () => {
    expect(
      dialogActionsWidth({
        secondary: [action('cancel', 'Esc')],
        primary: [action('install', 'y')],
      }),
    ).toBe('cancel Esc · install y'.length);
  });
});
