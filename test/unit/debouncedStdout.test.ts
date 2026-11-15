import { EventEmitter } from 'node:events';
import type { WriteStream } from 'node:tty';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debounceResize } from '../../src/ui/debouncedStdout.js';

function fakeStdout(): { stream: WriteStream; emitter: EventEmitter } {
  const emitter = Object.assign(new EventEmitter(), {
    columns: 80,
    rows: 24,
    isTTY: true,
    write: () => true,
  });
  return { stream: emitter as unknown as WriteStream, emitter };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('debounced resize stream', () => {
  it('coalesces rapid resize events into one notification', () => {
    vi.useFakeTimers();
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const listener = vi.fn();
    wrapped.on('resize', listener);

    emitter.emit('resize');
    emitter.emit('resize');
    emitter.emit('resize');
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(99);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('restarts the timeout while the terminal is still being resized', () => {
    vi.useFakeTimers();
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const listener = vi.fn();
    wrapped.on('resize', listener);

    emitter.emit('resize');
    vi.advanceTimersByTime(60);
    emitter.emit('resize');
    vi.advanceTimersByTime(60);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('repaints immediately when the terminal height shrinks', () => {
    vi.useFakeTimers();
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const listener = vi.fn();
    wrapped.on('resize', listener);

    emitter.rows = 18;
    emitter.emit('resize');
    expect(listener).toHaveBeenCalledTimes(1);

    emitter.rows = 30;
    emitter.emit('resize');
    expect(listener).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('removes resize listeners', () => {
    vi.useFakeTimers();
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const listener = vi.fn();
    wrapped.on('resize', listener);
    wrapped.off('resize', listener);

    emitter.emit('resize');
    vi.advanceTimersByTime(100);
    expect(listener).not.toHaveBeenCalled();
  });

  it('can drop the first resize listener without touching later ones', () => {
    vi.useFakeTimers();
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const first = vi.fn();
    const second = vi.fn();
    wrapped.on('resize', first);
    wrapped.on('resize', second);

    expect(wrapped.removeFirstResizeListener()).toBe(true);
    expect(wrapped.removeFirstResizeListener()).toBe(false);

    emitter.emit('resize');
    vi.advanceTimersByTime(100);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('supports one-shot resize listeners', () => {
    vi.useFakeTimers();
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const listener = vi.fn();
    wrapped.once('resize', listener);

    emitter.emit('resize');
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);

    emitter.emit('resize');
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('passes other events through immediately and reads live dimensions', () => {
    const { stream, emitter } = fakeStdout();
    const wrapped = debounceResize(stream, 100);
    const listener = vi.fn();
    wrapped.on('data', listener);

    emitter.emit('data', 'chunk');
    expect(listener).toHaveBeenCalledWith('chunk');
    emitter.columns = 120;
    expect(wrapped.columns).toBe(120);
  });

  it('clears and homes the screen after entering the alternate screen', () => {
    const writes: string[] = [];
    const emitter = Object.assign(new EventEmitter(), {
      columns: 80,
      rows: 24,
      isTTY: true,
      write: (chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      },
    });
    const wrapped = debounceResize(emitter as unknown as NodeJS.WriteStream, 100);

    wrapped.write('\x1b[?1049h');
    wrapped.write('frame');

    expect(writes[0]).toBe('\x1b[?1049h\x1b[2J\x1b[H');
    expect(writes[1]).toBe('frame');
  });
});
