import { describe, expect, it } from 'vitest';
import type { ConversationContextSnapshot } from '../../../src/agent/context.js';
import type { SessionFile, SessionStore } from '../../../src/agent/session.js';
import { SessionWriter } from '../../../src/server/sessionWriter.js';

describe('session writer', () => {
  it('flushAll waits for queued writes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let saved = false;
    const file = {
      version: 2,
      meta: {
        id: 'ses_test_flush',
        title: 'Flush test',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      context: { summary: '', turns: [] },
    } as unknown as SessionFile;
    const store = {
      load: async () => file,
      save: async () => {
        await gate;
        saved = true;
      },
    } as unknown as SessionStore;

    const writer = new SessionWriter(() => {}, store);
    void writer.finish('ses_test_flush', { summary: '', turns: [] } satisfies ConversationContextSnapshot);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(saved).toBe(false);

    const flushing = writer.flushAll();
    release();
    await flushing;
    expect(saved).toBe(true);
  });
});
