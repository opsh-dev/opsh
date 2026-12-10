import { describe, expect, it } from 'vitest';
import { OPSH_VERSION } from '../../../src/config/defaults.js';
import { updateBadge } from '../../../src/ui/updates.js';

describe('header version badge', () => {
  it('shows the running version when no update is known', () => {
    expect(updateBadge(undefined, 100)).toEqual({ text: `v${OPSH_VERSION}`, tone: 'muted' });
  });

  it('shows current and available versions on a wide header', () => {
    expect(
      updateBadge(
        { status: 'available', current: '0.1.9', latest: '0.2.0' },
        100,
      ),
    ).toEqual({ text: 'v0.1.9 → v0.2.0', tone: 'warning' });
  });

  it('compacts the available version on a narrow header', () => {
    expect(
      updateBadge(
        { status: 'available', current: '0.1.9', latest: '0.2.0' },
        60,
      ),
    ).toEqual({ text: 'v0.1.9 ↑', tone: 'warning' });
  });

  it('marks an installed release as needing a restart', () => {
    expect(
      updateBadge(
        { status: 'installed', current: '0.1.9', latest: '0.2.0' },
        100,
      ),
    ).toEqual({ text: 'v0.1.9 → v0.2.0 · restart', tone: 'warning' });
    expect(
      updateBadge(
        { status: 'installed', current: '0.1.9', latest: '0.2.0' },
        60,
      ),
    ).toEqual({ text: 'v0.2.0 · restart', tone: 'warning' });
  });

  it('shows progress while installing', () => {
    expect(
      updateBadge(
        { status: 'installing', current: '0.1.9', latest: '0.2.0' },
        100,
      ),
    ).toEqual({ text: 'upgrading v0.2.0…', tone: 'warning' });
    expect(
      updateBadge(
        { status: 'installing', current: '0.1.9', latest: '0.2.0' },
        60,
      ),
    ).toEqual({ text: 'upgrading…', tone: 'warning' });
  });
});
