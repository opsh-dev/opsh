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
  it('deletes the selected session on one press and keeps the menu open', async () => {
    const controller = new AppController();
    const { remove, summaries } = stubSessions(controller, [
      summary('ses_aaaaaaaa_1', 'Fix nginx'),
      summary('ses_bbbbbbbb_2', 'Rotate keys'),
    ]);
    (controller as unknown as { menu: { open: (kind: string) => void } }).menu.open('sessions');

    expect(controller.getSnapshot().menu?.items).toHaveLength(2);
    controller.sessionDeleteShortcut();
    await Promise.resolve();

    expect(remove).toHaveBeenCalledWith('ses_aaaaaaaa_1', 'Fix nginx');
    expect(summaries.map((entry) => entry.id)).toEqual(['ses_bbbbbbbb_2']);
    const menu = controller.getSnapshot().menu;
    expect(menu?.kind).toBe('sessions');
    expect(menu?.items.map((item) => item.id)).toEqual(['session:ses_bbbbbbbb_2']);
  });

  it('opens the rename field for the selected session', () => {
    const controller = new AppController();
    stubSessions(controller, [summary('ses_aaaaaaaa_1', 'Fix nginx')]);
    (controller as unknown as { menu: { open: (kind: string) => void } }).menu.open('sessions');

    controller.sessionRenameShortcut();

    const menu = controller.getSnapshot().menu;
    expect(menu?.kind).toBe('rename-session');
    expect(menu?.input?.value).toBe('Fix nginx');
    expect(menu?.args?.sessionId).toBe('ses_aaaaaaaa_1');
  });
});
