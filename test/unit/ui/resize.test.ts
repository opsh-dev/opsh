import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { installResizeFastPath } from '../../../src/ui/resize.js';

function harness(initial: { columns: number; rows: number }) {
  const signals = new EventEmitter();
  const stdout = { ...initial };
  const renderer = { resize: vi.fn() };
  const stop = installResizeFastPath(renderer, stdout, signals);
  return { signals, stdout, renderer, stop };
}

describe('resize fast path', () => {
  it('applies a height reduction without waiting for the debounce', () => {
    const { signals, stdout, renderer } = harness({ columns: 100, rows: 30 });

    stdout.rows = 20;
    signals.emit('SIGWINCH');

    expect(renderer.resize).toHaveBeenCalledWith(100, 20);
  });

  it('applies height growth without waiting for the debounce', () => {
    const { signals, stdout, renderer } = harness({ columns: 100, rows: 30 });

    stdout.rows = 40;
    signals.emit('SIGWINCH');

    expect(renderer.resize).toHaveBeenCalledWith(100, 40);
  });

  it('leaves width-only changes to the native debounce', () => {
    const { signals, stdout, renderer } = harness({ columns: 100, rows: 30 });

    stdout.columns = 80;
    signals.emit('SIGWINCH');

    expect(renderer.resize).not.toHaveBeenCalled();
  });

  it('compares against the previous height across events', () => {
    const { signals, stdout, renderer } = harness({ columns: 100, rows: 30 });

    stdout.rows = 20;
    signals.emit('SIGWINCH');
    stdout.rows = 25;
    signals.emit('SIGWINCH');
    stdout.rows = 15;
    signals.emit('SIGWINCH');

    expect(renderer.resize).toHaveBeenCalledTimes(3);
    expect(renderer.resize).toHaveBeenNthCalledWith(1, 100, 20);
    expect(renderer.resize).toHaveBeenNthCalledWith(2, 100, 25);
    expect(renderer.resize).toHaveBeenNthCalledWith(3, 100, 15);
  });

  it('ignores invalid terminal dimensions', () => {
    const { signals, stdout, renderer } = harness({ columns: 100, rows: 30 });

    stdout.rows = 0;
    signals.emit('SIGWINCH');
    stdout.rows = 20;
    stdout.columns = 0;
    signals.emit('SIGWINCH');
    stdout.columns = Number.MAX_SAFE_INTEGER;
    signals.emit('SIGWINCH');

    expect(renderer.resize).not.toHaveBeenCalled();
  });

  it('removes its signal listener when stopped', () => {
    const { signals, stdout, renderer, stop } = harness({ columns: 100, rows: 30 });

    stop();
    stdout.rows = 20;
    signals.emit('SIGWINCH');

    expect(renderer.resize).not.toHaveBeenCalled();
  });
});
