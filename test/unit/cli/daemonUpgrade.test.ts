import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonInfo } from '../../../src/protocol/types.js';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  ask: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock('../../../src/update/daemon.js', () => ({ findOutdatedDaemon: mocks.find }));
vi.mock('../../../src/cli/terminalPrompts.js', () => ({ readTerminalLine: mocks.ask }));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: mocks.spawn,
}));

const { offerDaemonRestart } = await import('../../../src/cli/daemonUpgrade.js');

const self = { command: '/usr/local/bin/opsh', args: [] };
const daemon = { pid: 4242, version: '0.2.9', clients: 1, runs: [{ id: 'drun_1' }] } as unknown as DaemonInfo;
let output = '';
const tty = { in: process.stdin.isTTY, err: process.stderr.isTTY };

function terminal(value: boolean): void {
  process.stdin.isTTY = value;
  process.stderr.isTTY = value;
}

beforeEach(() => {
  output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  mocks.find.mockResolvedValue(daemon);
  mocks.spawn.mockImplementation(() => ({
    once(event: string, listener: (code: number) => void) {
      if (event === 'exit') queueMicrotask(() => listener(3));
    },
  }));
});

afterEach(() => {
  process.stdin.isTTY = tty.in;
  process.stderr.isTTY = tty.err;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('daemon restart after an upgrade', () => {
  it('says nothing when no older daemon runs', async () => {
    mocks.find.mockResolvedValue(undefined);
    terminal(true);
    await offerDaemonRestart('0.3.0', self);
    expect(output).toBe('');
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it('only reports the command without a terminal', async () => {
    terminal(false);
    await offerDaemonRestart('0.3.0', self);
    expect(output).toContain('(pid 4242) still runs opsh 0.2.9, with 1 active run and 1 connected client.');
    expect(output).toContain('opsh daemon restart --wait');
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'n'])('leaves the daemon alone on %j', async (answer) => {
    terminal(true);
    mocks.ask.mockResolvedValue(answer);
    await offerDaemonRestart('0.3.0', self);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(output).toContain('Run "opsh daemon restart --wait"');
  });

  it('restarts with the installed opsh, waiting for runs, and keeps its exit code', async () => {
    terminal(true);
    mocks.ask.mockResolvedValue('y');
    await offerDaemonRestart('0.3.0', self);
    expect(mocks.spawn).toHaveBeenCalledWith(
      '/usr/local/bin/opsh',
      ['daemon', 'restart', '--wait'],
      expect.objectContaining({ stdio: 'inherit' }),
    );
    expect(process.exitCode).toBe(3);
  });
});
