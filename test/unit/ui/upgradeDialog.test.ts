import { describe, expect, it } from 'vitest';
import { HINTS, OVERLAY } from '../../../src/ui/design.js';
import {
  upgradeDialogBody,
  upgradeDialogHints,
  upgradeDialogTone,
  upgradeDialogWidth,
} from '../../../src/ui/upgradeDialogView.js';

describe('upgrade dialog view', () => {
  it('shows progress and results in one dialog', () => {
    expect(upgradeDialogBody({ phase: 'checking', current: '0.1.9' })).toBe(
      'Checking for updates…',
    );
    expect(upgradeDialogBody({ phase: 'up-to-date', current: '0.1.9' })).toBe(
      'opsh 0.1.9 is up to date.',
    );
    expect(
      upgradeDialogBody({ phase: 'available', current: '0.1.9', latest: '0.2.0' }),
    ).toContain('Current version   0.1.9');
    expect(
      upgradeDialogBody({ phase: 'available', current: '0.1.9', latest: '0.2.0' }),
    ).toContain('New version       0.2.0');
    expect(
      upgradeDialogBody({ phase: 'installed', current: '0.1.9', latest: '0.2.0' }),
    ).toContain('Restart opsh to use the new version.');
    expect(
      upgradeDialogBody({
        phase: 'error',
        current: '0.1.9',
        message: 'Could not check for updates: offline',
      }),
    ).toBe('Could not check for updates: offline');
  });

  it('only offers actions when there is a decision or a result to close', () => {
    expect(
      upgradeDialogHints({ phase: 'available', current: '0.1.9', latest: '0.2.0' }),
    ).toEqual([HINTS.install, HINTS.decline]);
    expect(upgradeDialogHints({ phase: 'checking', current: '0.1.9' })).toEqual([]);
    expect(
      upgradeDialogHints({ phase: 'installing', current: '0.1.9', latest: '0.2.0' }),
    ).toEqual([]);
    expect(upgradeDialogHints({ phase: 'up-to-date', current: '0.1.9' })).toEqual([
      HINTS.close,
    ]);
    expect(upgradeDialogHints({ phase: 'error', current: '0.1.9' })).toEqual([
      HINTS.close,
    ]);
  });

  it('uses a calm tone for progress and danger for errors', () => {
    expect(upgradeDialogTone({ phase: 'checking', current: '0.1.9' })).toBe('accent');
    expect(
      upgradeDialogTone({ phase: 'available', current: '0.1.9', latest: '0.2.0' }),
    ).toBe('accent');
    expect(upgradeDialogTone({ phase: 'up-to-date', current: '0.1.9' })).toBe('info');
    expect(
      upgradeDialogTone({ phase: 'installed', current: '0.1.9', latest: '0.2.0' }),
    ).toBe('warning');
    expect(upgradeDialogTone({ phase: 'error', current: '0.1.9' })).toBe('danger');
  });

  it('keeps short messages compact and caps long ones', () => {
    const short = upgradeDialogWidth('opsh 0.1.9 is up to date.', [HINTS.close]);
    expect(short).toBeGreaterThanOrEqual(36);
    expect(short).toBeLessThanOrEqual(OVERLAY.menuWidth);
    const long = upgradeDialogWidth('x'.repeat(500), [HINTS.close]);
    expect(long).toBe(OVERLAY.menuWidth);
  });
});
