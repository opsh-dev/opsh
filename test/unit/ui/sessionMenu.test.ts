import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../../../src/agent/session.js';
import { AppController } from '../../../src/ui/AppController.js';

const summary = (id: string, title: string): SessionSummary => ({
  id,
  title,
  createdAt: '2026-11-26T09:00:00.000Z',
  updatedAt: '2026-11-26T10:00:00.000Z',
  turns: 1,
});

/** Replace the controller's session layer so the menu can be exercised without disk I/O. */
function stubSessions(controller: AppController, summaries: SessionSummary[]) {
  const remove = vi.fn(async (id: string) => {
    const index = summaries.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    summaries.splice(index, 1);
    return true;
  });
  (controller as unknown as { sessions: unknown }).sessions = {
    choices: () => [...summaries],
    currentId: () => undefined,
    refreshChoices: async () => [...summaries],
    remove,
    resume: async () => {},
  };
  return { remove, summaries };
}

describe('session delete shortcut', () => {
  it('arms the selected session on the first press and removes it on the second', async () => {
    const controller = new AppController();
    const { remove, summaries } = stubSessions(controller, [
      summary('ses_aaaaaaaa_1', 'Fix nginx'),
      summary('ses_bbbbbbbb_2', 'Rotate keys'),
    ]);
    (controller as unknown as { menu: { open: (kind: string) => void } }).menu.open('sessions');

    expect(controller.getSnapshot().menu?.items).toHaveLength(2);
    controller.sessionShortcuts.sessionDeleteShortcut();
    expect(remove).not.toHaveBeenCalled();
    const armed = controller.getSnapshot().menu;
    expect(armed?.danger).toBe('session:ses_aaaaaaaa_1');
    expect(armed?.items).toHaveLength(2);

    controller.sessionShortcuts.sessionDeleteShortcut();
    await Promise.resolve();

    expect(remove).toHaveBeenCalledWith('ses_aaaaaaaa_1', 'Fix nginx');
    expect(summaries.map((entry) => entry.id)).toEqual(['ses_bbbbbbbb_2']);
    const menu = controller.getSnapshot().menu;
    expect(menu?.kind).toBe('sessions');
    expect(menu?.danger).toBeUndefined();
    expect(menu?.items.map((item) => item.id)).toEqual(['session:ses_bbbbbbbb_2']);
  });

  it('clears the red row when the two-second window expires', () => {
    vi.useFakeTimers();
    try {
      const controller = new AppController();
      const { remove } = stubSessions(controller, [summary('ses_aaaaaaaa_1', 'Fix nginx')]);
      (controller as unknown as { menu: { open: (kind: string) => void } }).menu.open('sessions');

      controller.sessionShortcuts.sessionDeleteShortcut();
      expect(controller.getSnapshot().menu?.danger).toBe('session:ses_aaaaaaaa_1');

      vi.advanceTimersByTime(2_001);
      expect(controller.getSnapshot().menu?.danger).toBeUndefined();

      controller.sessionShortcuts.sessionDeleteShortcut();
      expect(remove).not.toHaveBeenCalled();
      expect(controller.getSnapshot().menu?.danger).toBe('session:ses_aaaaaaaa_1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-arms a different row instead of deleting the first one', () => {
    const controller = new AppController();
    const { remove } = stubSessions(controller, [
      summary('ses_aaaaaaaa_1', 'Fix nginx'),
      summary('ses_bbbbbbbb_2', 'Rotate keys'),
    ]);
    (controller as unknown as { menu: { open: (kind: string) => void } }).menu.open('sessions');

    controller.sessionShortcuts.sessionDeleteShortcut();
    controller.menu.move(1);
    controller.sessionShortcuts.sessionDeleteShortcut();

    expect(remove).not.toHaveBeenCalled();
    expect(controller.getSnapshot().menu?.danger).toBe('session:ses_bbbbbbbb_2');
    controller.closeMenu();
  });

  it('opens the rename field and clears a pending delete', () => {
    const controller = new AppController();
    stubSessions(controller, [summary('ses_aaaaaaaa_1', 'Fix nginx')]);
    (controller as unknown as { menu: { open: (kind: string) => void } }).menu.open('sessions');

    controller.sessionShortcuts.sessionDeleteShortcut();
    expect(controller.getSnapshot().menu?.danger).toBe('session:ses_aaaaaaaa_1');

    controller.sessionShortcuts.sessionRenameShortcut();

    const menu = controller.getSnapshot().menu;
    expect(menu?.kind).toBe('rename-session');
    expect(menu?.danger).toBeUndefined();
    expect(menu?.input?.value).toBe('Fix nginx');
    expect(menu?.args?.sessionId).toBe('ses_aaaaaaaa_1');
  });
});
