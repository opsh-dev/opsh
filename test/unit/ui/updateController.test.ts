import { describe, expect, it, vi } from 'vitest';
import type { UpgradeOptions } from '../../../src/update/upgrade.js';
import { initialUIState, type UIState } from '../../../src/ui/state.js';
import {
  UpdateController,
  type UpdateControllerDeps,
} from '../../../src/ui/updateController.js';

type Check = Awaited<ReturnType<NonNullable<UpdateControllerDeps['check']>>>;
type Install = Awaited<ReturnType<NonNullable<UpdateControllerDeps['install']>>>;

function availableCheck(outdated = true): Check {
  return {
    current: '0.1.9',
    latest: outdated ? '0.2.0' : '0.1.9',
    outdated,
    tag: outdated ? 'v0.2.0' : 'v0.1.9',
  };
}

function setup(options: {
  state?: Partial<UIState>;
  checkResult?: Check;
  checkError?: Error;
  installResult?: Install;
  installError?: Error;
  outdatedDaemon?: UpdateControllerDeps['outdatedDaemon'];
} = {}) {
  let state: UIState = { ...initialUIState(), ...options.state };
  const error = vi.fn();
  const check = vi.fn(async () => {
    if (options.checkError) throw options.checkError;
    return options.checkResult ?? availableCheck();
  });
  const install = vi.fn(async (_options: UpgradeOptions) => {
    if (options.installError) throw options.installError;
    return options.installResult ?? { current: '0.1.9', latest: '0.2.0', updated: true };
  });
  const controller = new UpdateController({
    getState: () => state,
    update: (patch) => {
      state = { ...state, ...patch };
    },
    error,
    check,
    install,
    currentVersion: '0.1.9',
    ...(options.outdatedDaemon ? { outdatedDaemon: options.outdatedDaemon } : {}),
  });
  return { controller, state: () => state, error, check, install };
}

describe('update controller', () => {
  it('does nothing when the launch check is disabled', async () => {
    const harness = setup();
    harness.controller.start(false);
    await Promise.resolve();
    expect(harness.check).not.toHaveBeenCalled();
  });

  it('performs one launch check and advertises the release in the header', async () => {
    const harness = setup();
    harness.controller.start(true);
    await vi.waitFor(() => expect(harness.check).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(harness.state().update).toMatchObject({
        status: 'available',
        current: '0.1.9',
        latest: '0.2.0',
      }),
    );
    expect(harness.state().upgradeDialog).toBeUndefined();
    expect(harness.error).not.toHaveBeenCalled();
  });

  it('shows an up-to-date result in the dialog', async () => {
    const harness = setup({ checkResult: availableCheck(false) });
    await harness.controller.upgrade();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.state().upgradeDialog).toMatchObject({
      phase: 'up-to-date',
      current: '0.1.9',
    });
    expect(harness.state().update).toMatchObject({ status: 'idle', latest: '0.1.9' });
  });

  it('asks in the dialog before installing and then reports the installed release', async () => {
    const harness = setup();
    const running = harness.controller.upgrade();
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog).toMatchObject({
        phase: 'available',
        current: '0.1.9',
        latest: '0.2.0',
      }),
    );
    harness.controller.respond(true);
    await running;
    expect(harness.install).toHaveBeenCalledWith(
      expect.objectContaining({ currentVersion: '0.1.9', stdio: 'capture' }),
    );
    expect(harness.state().update).toMatchObject({
      status: 'installed',
      current: '0.1.9',
      latest: '0.2.0',
    });
    expect(harness.state().upgradeDialog).toMatchObject({
      phase: 'installed',
      latest: '0.2.0',
    });
  });

  it('names a background daemon that still runs the old release', async () => {
    const outdatedDaemon = vi.fn(async () => '0.1.9' as string | undefined);
    const harness = setup({ outdatedDaemon });
    const running = harness.controller.upgrade();
    await vi.waitFor(() => expect(harness.state().upgradeDialog?.phase).toBe('available'));
    harness.controller.respond(true);
    await running;
    expect(outdatedDaemon).toHaveBeenCalledWith('0.2.0');
    expect(harness.state().upgradeDialog).toMatchObject({ phase: 'installed', daemonVersion: '0.1.9' });

    // Reopened after the daemon was restarted, the dialog no longer names it.
    outdatedDaemon.mockResolvedValue(undefined);
    await harness.controller.upgrade();
    expect(harness.state().upgradeDialog).toEqual({ phase: 'installed', current: '0.1.9', latest: '0.2.0' });

    outdatedDaemon.mockRejectedValue(new Error('unreadable'));
    await harness.controller.upgrade();
    expect(harness.state().upgradeDialog?.phase).toBe('installed');
  });

  it('shows download progress while installing', async () => {
    const harness = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.install.mockImplementation(async (options) => {
      options.onProgress?.({
        stage: 'download',
        received: 6 * 1024 * 1024,
        total: 12 * 1024 * 1024,
      });
      await gate;
      return { current: '0.1.9', latest: '0.2.0', updated: true };
    });

    const running = harness.controller.upgrade();
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog?.phase).toBe('available'),
    );
    harness.controller.respond(true);
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog).toMatchObject({
        phase: 'installing',
        progress: {
          stage: 'download',
          received: 6 * 1024 * 1024,
          total: 12 * 1024 * 1024,
        },
      }),
    );
    release();
    await running;
    expect(harness.state().upgradeDialog?.phase).toBe('installed');
  });

  it('closes the dialog and keeps the available badge when cancelled', async () => {
    const harness = setup();
    const running = harness.controller.upgrade();
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog?.phase).toBe('available'),
    );
    harness.controller.respond(false);
    await running;
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.state().upgradeDialog).toBeUndefined();
    expect(harness.state().update).toMatchObject({
      status: 'available',
      latest: '0.2.0',
    });
  });

  it('reports a release installed earlier in this process without checking again', async () => {
    const harness = setup({
      state: {
        update: { status: 'installed', current: '0.1.9', latest: '0.2.0' },
      },
    });
    await harness.controller.upgrade();
    expect(harness.check).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.state().upgradeDialog).toMatchObject({
      phase: 'installed',
      latest: '0.2.0',
    });
  });

  it('shows a check failure in the dialog and keeps the known update available', async () => {
    const harness = setup({
      state: {
        update: { status: 'available', current: '0.1.9', latest: '0.2.0' },
      },
      checkError: new Error('offline'),
    });
    await harness.controller.upgrade();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.state().upgradeDialog).toMatchObject({
      phase: 'error',
      message: expect.stringContaining('Could not check for updates: offline'),
    });
    expect(harness.state().update).toMatchObject({
      status: 'available',
      latest: '0.2.0',
    });
  });

  it('shows an install failure in the dialog and keeps the update available for a retry', async () => {
    const harness = setup({ installError: new Error('checksum mismatch') });
    const running = harness.controller.upgrade();
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog?.phase).toBe('available'),
    );
    harness.controller.respond(true);
    await running;
    expect(harness.state().upgradeDialog).toMatchObject({
      phase: 'error',
      message: expect.stringContaining('Upgrade failed: checksum mismatch'),
    });
    expect(harness.state().update).toMatchObject({
      status: 'available',
      latest: '0.2.0',
    });
  });

  it('refuses a second upgrade while one is already running', async () => {
    const harness = setup();
    const first = harness.controller.upgrade();
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog?.phase).toBe('available'),
    );
    await harness.controller.upgrade();
    expect(harness.error).toHaveBeenCalledWith('An upgrade is already running.');
    harness.controller.respond(false);
    await first;
  });

  it('dismisses only finished dialogs', async () => {
    const harness = setup();
    const running = harness.controller.upgrade();
    await vi.waitFor(() =>
      expect(harness.state().upgradeDialog?.phase).toBe('available'),
    );
    harness.controller.dismiss();
    expect(harness.state().upgradeDialog?.phase).toBe('available');
    harness.controller.respond(false);
    await running;
  });
});
