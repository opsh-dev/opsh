import { describe, expect, it, vi } from 'vitest';
import { dispatchSlash, type CommandsHost } from '../../../../src/ui/input/commands.js';
import type { UIState } from '../../../../src/ui/state.js';

function host(): CommandsHost {
  return {
    getSnapshot: vi.fn(() => ({ transcript: [] }) as unknown as UIState),
    update: vi.fn(),
    error: vi.fn(),
    finishCommand: vi.fn(),
    showStatus: vi.fn(),
    showContext: vi.fn(async () => undefined),
    reloadContext: vi.fn(async () => undefined),
    upgrade: vi.fn(async () => undefined),
    runBtw: vi.fn(async () => undefined),
    toggleSidebar: vi.fn(),
    showAudit: vi.fn(async () => undefined),
    cancelTask: vi.fn(),
    clearSession: vi.fn(() => true),
    newSession: vi.fn(),
    forkSession: vi.fn(async () => true),
    requestExit: vi.fn(),
    openMenu: vi.fn(),
  };
}

describe('slash command dispatch', () => {
  it('passes an inline /btw question to the runtime', async () => {
    const commands = host();
    await dispatchSlash('/btw why did step 2 fail?', commands);
    expect(commands.runBtw).toHaveBeenCalledWith('why did step 2 fail?');
    expect(commands.finishCommand).not.toHaveBeenCalled();
  });

  it('opens the /btw prompt when no question is supplied', async () => {
    const commands = host();
    await dispatchSlash('/btw', commands);
    expect(commands.runBtw).toHaveBeenCalledWith('');
  });

  it('rejects the removed /runs command', async () => {
    const commands = host();
    await dispatchSlash('/runs', commands);
    expect(commands.error).toHaveBeenCalledWith('Unknown command /runs. Use /help.');
  });

  it('opens the runbook picker', async () => {
    const commands = host();
    await dispatchSlash('/runbooks', commands);
    expect(commands.openMenu).toHaveBeenCalledWith('runbook');
  });

  it('dispatches /reload to refresh context sources', async () => {
    const commands = host();
    await dispatchSlash('/reload', commands);
    expect(commands.reloadContext).toHaveBeenCalledTimes(1);
    expect(commands.finishCommand).not.toHaveBeenCalled();
  });

  it('dispatches /upgrade without folding it into a report', async () => {
    const commands = host();
    await dispatchSlash('/upgrade', commands);
    expect(commands.upgrade).toHaveBeenCalledTimes(1);
    expect(commands.finishCommand).not.toHaveBeenCalled();
  });
});
