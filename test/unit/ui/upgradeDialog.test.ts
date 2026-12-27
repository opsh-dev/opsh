import { describe, expect, it } from 'vitest';
import { OVERLAY } from '../../../src/ui/design.js';
import {
  upgradeDialogActions,
  upgradeDialogBody,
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
    ).toBe('opsh 0.2.0 installed.\n\nRestart opsh to use the new version.');
    expect(
      upgradeDialogBody({ phase: 'installed', current: '0.1.9', latest: '0.2.0', daemonVersion: '0.1.9' }),
    ).toContain('The daemon still runs opsh 0.1.9. Update it with:\nopsh daemon restart --wait');
    expect(
      upgradeDialogBody({
        phase: 'error',
        current: '0.1.9',
        message: 'Could not check for updates: offline',
      }),
    ).toBe('Could not check for updates: offline');
  });

  it('shows download progress and later install stages', () => {
    const body = upgradeDialogBody({
      phase: 'installing',
      current: '0.1.9',
      latest: '0.2.0',
      progress: {
        stage: 'download',
        received: 6 * 1024 * 1024,
        total: 12 * 1024 * 1024,
      },
    });
    expect(body).toContain('Installing opsh 0.2.0');
    expect(body).toContain('█');
    expect(body).toContain('50%');
    expect(body).toContain('6.0 MB/12.0 MB');
    expect(
      upgradeDialogBody({
        phase: 'installing',
        current: '0.1.9',
        latest: '0.2.0',
        progress: { stage: 'verify' },
      }),
    ).toContain('Verifying checksum');
    expect(
      upgradeDialogBody({ phase: 'installing', current: '0.1.9', latest: '0.2.0' }),
    ).toBe('Installing opsh 0.2.0…');
  });

  it('only offers actions when there is a decision or a result to close', () => {
    expect(
      upgradeDialogActions({ phase: 'available', current: '0.1.9', latest: '0.2.0' }),
    ).toEqual({
      secondary: [{ id: 'cancel', label: 'cancel', key: 'Esc' }],
      primary: [{ id: 'install', label: 'install', key: 'y' }],
    });
    expect(upgradeDialogActions({ phase: 'checking', current: '0.1.9' })).toEqual({});
    expect(
      upgradeDialogActions({ phase: 'installing', current: '0.1.9', latest: '0.2.0' }),
    ).toEqual({});
    expect(upgradeDialogActions({ phase: 'up-to-date', current: '0.1.9' })).toEqual({
      primary: [{ id: 'close', label: 'close', key: 'Enter' }],
    });
    expect(upgradeDialogActions({ phase: 'error', current: '0.1.9' })).toEqual({
      primary: [{ id: 'close', label: 'close', key: 'Enter' }],
    });
  });

  it('keeps short messages compact and caps long ones', () => {
    const actions = { primary: [{ id: 'close' as const, label: 'close', key: 'Enter' }] };
    const short = upgradeDialogWidth('opsh 0.1.9 is up to date.', actions);
    expect(short).toBeGreaterThanOrEqual(36);
    expect(short).toBeLessThanOrEqual(OVERLAY.menuWidth);
    const long = upgradeDialogWidth('x'.repeat(500), actions);
    expect(long).toBe(OVERLAY.menuWidth);
  });
});
