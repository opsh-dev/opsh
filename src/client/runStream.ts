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
  private readonly unwatch: () => void;

  constructor(
    private readonly client: DaemonClient,
    readonly runId: string,
    private readonly handlers: RunStreamHandlers,
  ) {
    this.unwatch = client.watchRun(runId, {
      event: (envelope) => {
        if (this.attaching) this.held.push(envelope);
        else this.deliver(envelope);
      },
      end: (run, context) => {
        if (this.attaching) this.heldEnd = { run, ...(context ? { context } : {}) };
        else this.finish(run, context);
      },
      interaction: (interaction) => handlers.interaction(interaction),
      resolved: (id, by) => handlers.resolved(id, by),
    });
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
