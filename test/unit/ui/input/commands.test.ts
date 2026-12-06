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
    showContext: vi.fn(),
    showRuns: vi.fn(async () => undefined),
    toggleSidebar: vi.fn(),
    showAudit: vi.fn(async () => undefined),
    cancelTask: vi.fn(),
    clearSession: vi.fn(() => true),
    newSession: vi.fn(),
    requestExit: vi.fn(),
    openMenu: vi.fn(),
  };
}

describe('slash command dispatch', () => {
  it('runs the /runs report and folds its output', async () => {
    const commands = host();
    await dispatchSlash('/runs', commands);
    expect(commands.showRuns).toHaveBeenCalledTimes(1);
    expect(commands.finishCommand).toHaveBeenCalledWith('/runs', 0);
  });

  it('rejects inline arguments for /runs', async () => {
    const commands = host();
    await dispatchSlash('/runs web-01', commands);
    expect(commands.error).toHaveBeenCalledWith(expect.stringContaining('does not take arguments'));
    expect(commands.showRuns).not.toHaveBeenCalled();
  });

  it('opens the runbook picker', async () => {
    const commands = host();
    await dispatchSlash('/runbooks', commands);
    expect(commands.openMenu).toHaveBeenCalledWith('runbook');
  });
});
