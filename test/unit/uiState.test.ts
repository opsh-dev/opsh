import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';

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
