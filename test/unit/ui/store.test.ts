import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIStore } from '../../../src/ui/store.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('UIStore notification coalescing', () => {
  it('updates state synchronously but publishes bursts once per frame', () => {
    vi.useFakeTimers();
    const store = new UIStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.update({ input: 'a' });
    expect(store.getSnapshot().input).toBe('a');
    expect(listener).toHaveBeenCalledTimes(1);

    store.update({ input: 'ab' });
    store.update({ input: 'abc' });
    expect(store.getSnapshot().input).toBe('abc');
    expect(listener).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(24);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('can flush a pending publication immediately', () => {
    vi.useFakeTimers();
    const store = new UIStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.update({ input: 'x' });
    store.update({ input: 'xy' });
    expect(listener).toHaveBeenCalledTimes(1);
    store.flush();
    expect(listener).toHaveBeenCalledTimes(2);
    store.flush();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
