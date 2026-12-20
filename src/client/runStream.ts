import type { ConversationContextSnapshot } from '../schema/session.js';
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
 * Ordered, de-duplicated view of one daemon run.
 *
 * `attach` asks the daemon for the run's snapshot and buffered events, then
 * opens the run's SSE feed from the last sequence it delivered. Events raised
 * while the attach is in flight stay in the daemon's replay buffer, so the
 * feed resumes without a gap or a second copy.
 */
export class RunStream {
  private lastSeq = 0;
  private ended = false;
  private stopWatching?: () => void;
  private stopStream?: () => void;
  private readonly interactions = new Set<string>();

  constructor(
    private readonly client: DaemonClient,
    readonly runId: string,
    private readonly handlers: RunStreamHandlers,
    options: { fromSeq?: number } = {},
  ) {
    this.lastSeq = Math.max(0, Math.floor(options.fromSeq ?? 0));
    this.stopWatching = client.watchRun(runId, {
      event: (envelope) => this.deliver(envelope),
      end: (run, context) => this.finish(run, context),
      interaction: (interaction) => this.interaction(interaction),
      resolved: (id, by) => handlers.resolved(id, by),
    });
  }

  get sequence(): number {
    return this.lastSeq;
  }

  /** Attach (or re-attach) and replay what was missed since the last delivered event. */
  async attach(): Promise<AttachResult> {
    try {
      const result = await this.client.request('run.attach', { runId: this.runId, fromSeq: this.lastSeq });
      for (const envelope of result.events) this.deliver(envelope);
      for (const interaction of result.interactions) this.interaction(interaction);
      if (result.run.status !== 'running') {
        this.finish(result.run, result.context);
        return result;
      }
      this.stopStream?.();
      this.stopStream = this.client.subscribeRun(this.runId, this.lastSeq);
      return result;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Stop receiving; the run keeps going in the daemon. */
  async detach(): Promise<void> {
    this.dispose();
    if (this.ended || this.client.closed) return;
    await this.client.request('run.detach', { runId: this.runId }).catch(() => {});
  }

  /** Stop receiving locally without telling the daemon, for example after a disconnect. */
  dispose(): void {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.stopStream?.();
    this.stopStream = undefined;
  }

  private deliver(envelope: EventEnvelope): void {
    if (envelope.seq <= this.lastSeq) return;
    this.lastSeq = envelope.seq;
    this.handlers.event(envelope);
  }

  private interaction(interaction: Interaction): void {
    if (this.interactions.has(interaction.id)) return;
    this.interactions.add(interaction.id);
    this.handlers.interaction(interaction);
  }

  private finish(run: RunInfo, context?: ConversationContextSnapshot): void {
    if (this.ended) return;
    this.ended = true;
    this.dispose();
    this.handlers.end(run, context);
  }
}
