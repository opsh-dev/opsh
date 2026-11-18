import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';

describe('quiet state-only commands', () => {
  it('does not add transcript blocks for clearing the screen or changing targets', async () => {
    const controller = new AppController();
    await controller.handleSlash('/clear');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    await controller.handleSlash('/reset');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    await controller.handleSlash('/target');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('does not narrate sidebar visibility changes', async () => {
    const controller = new AppController();
    await controller.handleSlash('/sidebar');
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    await controller.handleSlash('/sidebar');
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('rejects the removed inline-argument form', async () => {
    const controller = new AppController();
    await controller.handleSlash('/sidebar hide');
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
    expect(controller.getSnapshot().transcript[0]).toMatchObject({
      kind: 'notice',
      tone: 'error',
    });
  });

  it('rejects arguments for commands that now open a picker', async () => {
    const controller = new AppController();
    await controller.handleSlash('/target web-01');
    expect(controller.getSnapshot().commandMenu).toBeUndefined();
    expect(controller.getSnapshot().transcript[0]).toMatchObject({
      kind: 'notice',
      tone: 'error',
    });
  });
});
