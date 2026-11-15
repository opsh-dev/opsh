import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';

describe('session context controls', () => {
  it('reports an empty context before the first task', async () => {
    const controller = new AppController();
    await controller.handleSlash('/context');
    expect(
      controller
        .getSnapshot()
        .transcript.some(
          (item) => item.kind === 'notice' && item.text.includes('Agent context is empty'),
        ),
    ).toBe(true);
  });

  it('clears only the transcript with /clear and both with /reset', async () => {
    const controller = new AppController();
    controller.showNotice('first notice');
    await controller.handleSlash('/clear');
    expect(
      controller
        .getSnapshot()
        .transcript.some((item) => item.kind === 'notice' && item.text === 'first notice'),
    ).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(1);

    controller.showNotice('second notice');
    await controller.handleSlash('/reset');
    expect(
      controller
        .getSnapshot()
        .transcript.some((item) => item.kind === 'notice' && item.text === 'second notice'),
    ).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(1);
  });
});

describe('thinking display', () => {
  it('starts hidden and can be toggled from the prompt', async () => {
    const controller = new AppController();
    expect(controller.getSnapshot().showThinking).toBe(false);

    controller.toggleThinking();
    expect(controller.getSnapshot().showThinking).toBe(true);

    await controller.handleSlash('/thinking hide');
    expect(controller.getSnapshot().showThinking).toBe(false);
  });
});

describe('sidebar visibility', () => {
  it('starts visible and toggles', () => {
    const controller = new AppController();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
    controller.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    controller.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
  });

  it('returns focus to the prompt when the sidebar is hidden', () => {
    const controller = new AppController();
    controller.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('sidebar');

    controller.setSidebarHidden(true);
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    expect(controller.getSnapshot().focus).toBe('input');

    controller.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('input');
  });

  it('hides the sidebar during selection mode and restores it', () => {
    const controller = new AppController();
    controller.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('sidebar');

    controller.enterSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    expect(controller.getSnapshot().focus).toBe('input');

    controller.exitSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
    expect(controller.getSnapshot().focus).toBe('sidebar');
  });

  it('keeps a sidebar hidden before selection mode hidden afterwards', () => {
    const controller = new AppController();
    controller.setSidebarHidden(true);

    controller.enterSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);

    controller.exitSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
  });

  it('does not show the sidebar while selection mode is active', () => {
    const controller = new AppController();
    controller.enterSelectionMode();

    controller.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);

    controller.setSidebarHidden(false);
    expect(controller.getSnapshot().sidebarHidden).toBe(true);

    controller.exitSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
  });
});
