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
});
