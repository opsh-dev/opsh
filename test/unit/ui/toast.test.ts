import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../../src/ui/AppController.js';

describe('toast notifications', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('auto-dismisses after the requested duration', () => {
    const controller = new AppController();
    controller.showToast('Copied to clipboard', 'success', 1000);
    expect(controller.getSnapshot().toast).toMatchObject({
      text: 'Copied to clipboard',
      tone: 'success',
    });
    vi.advanceTimersByTime(999);
    expect(controller.getSnapshot().toast).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(controller.getSnapshot().toast).toBeUndefined();
  });

  it('replaces the previous toast and restarts the timer', () => {
    const controller = new AppController();
    controller.showToast('first', 'info', 1000);
    vi.advanceTimersByTime(500);
    controller.showToast('second', 'error', 1000);
    vi.advanceTimersByTime(500);
    expect(controller.getSnapshot().toast?.text).toBe('second');
    vi.advanceTimersByTime(499);
    expect(controller.getSnapshot().toast?.text).toBe('second');
    vi.advanceTimersByTime(1);
    expect(controller.getSnapshot().toast).toBeUndefined();
  });

  it('can be dismissed immediately', () => {
    const controller = new AppController();
    controller.showToast('temporary');
    controller.dismissToast();
    expect(controller.getSnapshot().toast).toBeUndefined();
  });
});
