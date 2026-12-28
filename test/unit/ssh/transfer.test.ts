import { afterEach, expect, it, vi } from 'vitest';
import { TransferGuard } from '../../../src/ssh/transfer.js';

afterEach(() => vi.useRealTimers());

it('leaves no timer behind when chunks arrive after a cancel', async () => {
  vi.useFakeTimers();
  const abort = new AbortController();
  const guard = new TransferGuard({ idleTimeoutMs: 60_000, signal: abort.signal });
  const running = guard.run(new Promise(() => {}));
  abort.abort();
  await expect(running).rejects.toThrow('cancelled');
  guard.progress();
  expect(vi.getTimerCount()).toBe(0);
});
