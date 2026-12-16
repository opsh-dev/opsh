import { contextTurnFromTask } from '../agent/context.js';
import { SessionStore } from '../agent/session.js';
import {
  isSessionId,
  mergeContextSnapshot,
  type ConversationContextSnapshot,
} from '../schema/session.js';
import type { TaskRecord } from '../core/types.js';
import type { Redactor } from '../safety/redaction.js';

/**
 * Persists a run's outcome in its session file while no session-owning client
 * (the TUI) is attached, so a detached run is not lost when it finishes.
 *
 * Each write reloads the file first: a TUI may have written it since the last
 * daemon write. Writes for one session are serialized, and `flush` lets a TUI
 * that is about to take over wait for them.
 */
export class SessionWriter {
  private readonly chains = new Map<string, Promise<void>>();

  constructor(
    private readonly log: (line: string) => void,
    private readonly store = new SessionStore(),
  ) {}

  /** Record the in-progress turn, as the TUI does after each tool result. */
  checkpoint(sessionId: string, task: TaskRecord, redactor: Redactor): Promise<void> {
    return this.enqueue(sessionId, async () => {
      const file = await this.store.load(sessionId);
      if (!file) return;
      file.pendingTurn = contextTurnFromTask(task, redactor, task.mode);
      await this.store.save(file);
    });
  }

  /** Fold the finished run's context into the session and clear the pending turn. */
  finish(sessionId: string, context: ConversationContextSnapshot): Promise<void> {
    return this.enqueue(sessionId, async () => {
      const file = await this.store.load(sessionId);
      if (!file) {
        this.log(`session ${sessionId}: not found; finished run was not persisted`);
        return;
      }
      file.context = mergeContextSnapshot(file.context, context);
      file.pendingTurn = undefined;
      await this.store.save(file);
    });
  }

  /** Wait for every queued write to `sessionId`. */
  async flush(sessionId: string): Promise<void> {
    await this.chains.get(sessionId);
  }

  /** Wait for every queued write, for example before the daemon exits. */
  async flushAll(): Promise<void> {
    while (this.chains.size > 0) await Promise.all([...this.chains.values()]);
  }

  private enqueue(sessionId: string, write: () => Promise<void>): Promise<void> {
    if (!isSessionId(sessionId)) return Promise.resolve();
    const previous = this.chains.get(sessionId) ?? Promise.resolve();
    const next = previous.then(write).catch((error: unknown) => {
      this.log(`session ${sessionId}: write failed: ${(error as Error).message}`);
    });
    this.chains.set(sessionId, next);
    void next.then(() => {
      if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
    });
    return next;
  }
}
