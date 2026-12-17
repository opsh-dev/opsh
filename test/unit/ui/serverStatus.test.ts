import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonClient } from '../../../src/client/client.js';
import { DaemonController } from '../../../src/ui/remote/daemonController.js';
import type { HostInventory } from '../../../src/ui/remote/hostInventory.js';

function setup() {
  let connection!: (connected: boolean) => void;
  let close!: () => void;
  const client = {
    closed: false,
    onHosts: () => {},
    onInteraction: () => {},
    onInteractionResolved: () => {},
    onNotice: () => {},
    onRunStatus: () => {},
    onConnection: (listener: typeof connection) => (connection = listener),
    onClose: (listener: () => void) => (close = listener),
    close: () => {},
  } as unknown as DaemonClient;
  const seen: string[] = [];
  const controller = new DaemonController(client, {
    cwd: '/',
    local: {} as HostInventory,
    requestApproval: async () => ({ approved: false, source: 'user' }),
    requestSecret: async () => '',
    notice: () => {},
    onHostView: () => {},
    onReconnecting: (reconnecting) => seen.push(reconnecting ? 'reconnecting' : 'back'),
    onDisconnect: () => seen.push('lost'),
  });
  return { controller, seen, connection, close };
}

describe('daemon connection reporting', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('ignores a brief drop', () => {
    const { seen, connection } = setup();
    connection(true);
    connection(false);
    vi.advanceTimersByTime(500);
    connection(true);
    vi.advanceTimersByTime(5_000);
    expect(seen).toEqual([]);
  });

  it('reports a longer drop and the recovery once each', () => {
    const { seen, connection } = setup();
    connection(false);
    vi.advanceTimersByTime(1_000);
    connection(true);
    expect(seen).toEqual(['reconnecting', 'back']);
  });

  it('never reports reconnecting after the connection is lost or closed', () => {
    const lost = setup();
    lost.connection(false);
    lost.close();
    vi.advanceTimersByTime(5_000);
    expect(lost.seen).toEqual(['lost']);

    const closed = setup();
    closed.connection(false);
    closed.controller.close();
    vi.advanceTimersByTime(5_000);
    expect(closed.seen).toEqual([]);
  });
});
