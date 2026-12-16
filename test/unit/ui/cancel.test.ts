import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../../src/ui/AppController.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('prompt clearing and cancellation', () => {
  it('clears a non-empty prompt with Ctrl+C', () => {
    const controller = new AppController();
    controller.nav.setInput('ls -la');
    controller.ctrlC();
    expect(controller.getSnapshot().input).toBe('');
  });

  it('does not add transcript noise on an idle empty Ctrl+C', () => {
    const controller = new AppController();
    controller.ctrlC();
    expect(controller.getSnapshot().input).toBe('');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('arms cancellation on the first Esc and cancels on the second', () => {
    const controller = new AppController();
    controller.update({ taskRunning: true });
    controller.requestCancelWithEscape();
    expect(controller.getSnapshot().cancelArmed).toBe(true);
    expect(controller.getSnapshot().taskRunning).toBe(true);
    expect(controller.getSnapshot().transcript).toHaveLength(0);

    controller.requestCancelWithEscape();
    expect(controller.getSnapshot().cancelArmed).toBe(false);
    expect(controller.getSnapshot().taskRunning).toBe(true);
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('disarms the second-Esc window after two seconds', () => {
    vi.useFakeTimers();
    const controller = new AppController();
    controller.update({ taskRunning: true });
    controller.requestCancelWithEscape();
    expect(controller.getSnapshot().cancelArmed).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(controller.getSnapshot().cancelArmed).toBe(false);
  });

  it('does not cancel or disarm a running task with Ctrl+C', () => {
    const controller = new AppController();
    controller.update({ taskRunning: true });
    controller.requestCancelWithEscape();
    controller.nav.setInput('clear me');
    controller.ctrlC();
    expect(controller.getSnapshot().input).toBe('');
    expect(controller.getSnapshot().cancelArmed).toBe(true);
    expect(controller.getSnapshot().taskRunning).toBe(true);
  });
});
