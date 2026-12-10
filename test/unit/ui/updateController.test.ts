import { describe, expect, it, vi } from 'vitest';
import type { UpgradeOptions } from '../../../src/cli/upgrade.js';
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
  confirmResult?: boolean;
  confirm?: (current: string, latest: string) => Promise<boolean>;
} = {}) {
  let state: UIState = { ...initialUIState(), ...options.state };
  const openReport = vi.fn();
  const error = vi.fn();
  const showToast = vi.fn();
  const dismissToast = vi.fn();
  const confirm = vi.fn(
    options.confirm ??
      (async () => options.confirmResult ?? true),
  );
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
    openReport,
    error,
    showToast,
    dismissToast,
    confirm,
    check,
    install,
    currentVersion: '0.1.9',
  });
  return {
    controller,
    state: () => state,
    openReport,
    error,
    showToast,
    dismissToast,
    confirm,
    check,
    install,
  };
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
    expect(harness.openReport).not.toHaveBeenCalled();
    expect(harness.error).not.toHaveBeenCalled();
  });

  it('reports an up-to-date result without asking or installing', async () => {
    const harness = setup({ checkResult: availableCheck(false) });
    await harness.controller.upgrade();
    expect(harness.confirm).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.openReport).toHaveBeenCalledWith(
      'opsh upgrade',
      'opsh 0.1.9 is up to date.',
    );
    expect(harness.state().update).toMatchObject({ status: 'idle', latest: '0.1.9' });
  });

  it('asks before installing and reports the installed release', async () => {
    const harness = setup();
    await harness.controller.upgrade();
    expect(harness.confirm).toHaveBeenCalledWith('0.1.9', '0.2.0');
    expect(harness.install).toHaveBeenCalledWith(
      expect.objectContaining({ currentVersion: '0.1.9', stdio: 'capture' }),
    );
    expect(harness.state().update).toMatchObject({
      status: 'installed',
      current: '0.1.9',
      latest: '0.2.0',
    });
    expect(harness.openReport).toHaveBeenCalledWith(
      'opsh upgrade',
      expect.stringContaining('opsh 0.2.0 installed.'),
    );
  });

  it('keeps the available badge when the operator cancels', async () => {
    const harness = setup({ confirmResult: false });
    await harness.controller.upgrade();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.state().update).toMatchObject({
      status: 'available',
      current: '0.1.9',
      latest: '0.2.0',
    });
  });

  it('does not check or install again after a release was installed in this process', async () => {
    const harness = setup({
      state: {
        update: { status: 'installed', current: '0.1.9', latest: '0.2.0' },
      },
    });
    await harness.controller.upgrade();
    expect(harness.check).not.toHaveBeenCalled();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.openReport).toHaveBeenCalledWith(
      'opsh upgrade',
      expect.stringContaining('Restart opsh to use it.'),
    );
  });

  it('reports a failed check and keeps the known update available', async () => {
    const harness = setup({
      state: {
        update: { status: 'available', current: '0.1.9', latest: '0.2.0' },
      },
      checkError: new Error('offline'),
    });
    await harness.controller.upgrade();
    expect(harness.install).not.toHaveBeenCalled();
    expect(harness.error).toHaveBeenCalledWith(
      expect.stringContaining('opsh upgrade failed: offline'),
    );
    expect(harness.state().update).toMatchObject({
      status: 'available',
      latest: '0.2.0',
    });
  });

  it('reports an install failure and keeps the update available for a retry', async () => {
    const harness = setup({ installError: new Error('checksum mismatch') });
    await harness.controller.upgrade();
    expect(harness.error).toHaveBeenCalledWith(
      expect.stringContaining('opsh upgrade failed: checksum mismatch'),
    );
    expect(harness.state().update).toMatchObject({
      status: 'available',
      latest: '0.2.0',
    });
  });

  it('refuses a second upgrade while one is already running', async () => {
    let release: (value: boolean) => void = () => {};
    const harness = setup({
      confirm: () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    });
    const first = harness.controller.upgrade();
    await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalled());
    await harness.controller.upgrade();
    expect(harness.error).toHaveBeenCalledWith('An upgrade is already running.');
    release(false);
    await first;
  });
});
