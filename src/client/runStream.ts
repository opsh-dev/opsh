import type { ConversationContextSnapshot } from '../agent/context.js';
import type { AttachResult, EventEnvelope, Interaction, RunInfo } from '../protocol/types.js';
import type { DaemonClient } from './client.js';

export interface RunStreamHandlers {
  /** Events in sequence order, each delivered once. */
  event(envelope: EventEnvelope): void;
  end(run: RunInfo, context?: ConversationContextSnapshot): void;
  interaction(interaction: Interaction): void;
  resolved(interactionId: string, by?: string): void;
}

/**
 * Ordered, de-duplicated view of one daemon run. Live events that arrive
 * while an attach is in flight are held and applied after the attach replay,
 * skipping any sequence number already delivered.
 */
export class RunStream {
  private lastSeq = 0;
  private attaching = false;
  private held: EventEnvelope[] = [];
  private heldEnd?: { run: RunInfo; context?: ConversationContextSnapshot };
  private ended = false;
  private stopWatching?: () => void;

  constructor(
    private readonly client: DaemonClient,
    readonly runId: string,
    private readonly handlers: RunStreamHandlers,
  ) {
    // The client replays events parked before this stream existed
    // synchronously, possibly including the end. Defer them, and anything that
    // follows until then, so the caller finishes wiring up its handlers first.
    let early: Array<() => void> | undefined = [];
    const later = (apply: () => void): void => {
      if (early) early.push(apply);
      else apply();
    };
    const stop = client.watchRun(runId, {
      event: (envelope) =>
        later(() => {
          if (this.attaching) this.held.push(envelope);
          else this.deliver(envelope);
        }),
      end: (run, context) =>
        later(() => {
          if (this.attaching) this.heldEnd = { run, ...(context ? { context } : {}) };
          else this.finish(run, context);
        }),
      interaction: (interaction) => later(() => handlers.interaction(interaction)),
      resolved: (id, by) => later(() => handlers.resolved(id, by)),
    });
    this.stopWatching = stop;
    queueMicrotask(() => {
      const pending = early ?? [];
      early = undefined;
      for (const apply of pending) apply();
    });
  }

  private unwatch(): void {
    this.stopWatching?.();
    this.stopWatching = undefined;
  }

  get sequence(): number {
    return this.lastSeq;
  }

  /** Attach (or re-attach) and replay what was missed since the last delivered event. */
  async attach(): Promise<AttachResult> {
    this.attaching = true;
    try {
      const result = await this.client.request('run.attach', { runId: this.runId, fromSeq: this.lastSeq });
      for (const envelope of result.events) this.deliver(envelope);
      for (const envelope of this.held) this.deliver(envelope);
      for (const interaction of result.interactions) this.handlers.interaction(interaction);
      if (this.heldEnd) this.finish(this.heldEnd.run, this.heldEnd.context);
      else if (result.run.status !== 'running') this.finish(result.run, result.context);
      return result;
    } finally {
      this.attaching = false;
      this.held = [];
      this.heldEnd = undefined;
    }
  }

  /** Stop receiving; the run keeps going in the daemon. */
  async detach(): Promise<void> {
    this.unwatch();
    if (this.ended || this.client.closed) return;
    await this.client.request('run.detach', { runId: this.runId }).catch(() => {});
  }

  /** Stop receiving locally without telling the daemon, for example after a disconnect. */
  dispose(): void {
    this.unwatch();
  }

  private deliver(envelope: EventEnvelope): void {
    if (envelope.seq <= this.lastSeq) return;
    this.lastSeq = envelope.seq;
    this.handlers.event(envelope);
  }

  private finish(run: RunInfo, context?: ConversationContextSnapshot): void {
    if (this.ended) return;
    this.ended = true;
    this.unwatch();
    this.handlers.end(run, context);
  }
}
