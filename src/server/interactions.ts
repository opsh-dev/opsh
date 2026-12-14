import { randomUUID } from 'node:crypto';
import type {
  ApprovalInteraction,
  Interaction,
  InteractionReply,
  SecretInteraction,
} from '../protocol/types.js';
import type { ClientHandle } from './types.js';

/** Who may see and answer an interaction. Recipients are re-read on every change. */
export interface Audience {
  recipients(): ClientHandle[];
}

export type InteractionOutcome =
  | { kind: 'reply'; reply: InteractionReply; by: ClientHandle }
  | { kind: 'timeout' }
  | { kind: 'aborted' };

type InteractionBody = Omit<ApprovalInteraction, 'id'> | Omit<SecretInteraction, 'id'>;

interface Pending {
  interaction: Interaction;
  audience: Audience;
  delivered: Map<string, ClientHandle>;
  timer?: ReturnType<typeof setTimeout>;
  settle: (outcome: InteractionOutcome) => void;
}

export interface InteractionBrokerOptions {
  /** How long an interaction may wait with no recipient before it fails closed. */
  timeoutMs: () => number;
}

/**
 * Routes approvals and secret prompts to the clients that may answer them.
 *
 * - An interaction is delivered to its audience (for a run: the clients
 *   attached to it) and re-delivered when a client attaches later.
 * - The first valid reply from a current recipient wins. A client outside the
 *   audience cannot answer, so attaching to a run is what grants the right to
 *   approve its actions. Every other recipient is told it was resolved.
 * - With no recipient, a timer runs; when it fires the caller gets `timeout`
 *   and must deny. Nothing is approved by absence.
 */
export class InteractionBroker {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly options: InteractionBrokerOptions) {}

  request(body: InteractionBody, audience: Audience, signal?: AbortSignal): Promise<InteractionOutcome> {
    const interaction = { ...body, id: `int_${randomUUID()}` } as Interaction;
    return new Promise<InteractionOutcome>((resolve) => {
      if (signal?.aborted) {
        resolve({ kind: 'aborted' });
        return;
      }
      const onAbort = (): void => entry.settle({ kind: 'aborted' });
      const entry: Pending = {
        interaction,
        audience,
        delivered: new Map(),
        settle: (outcome) => {
          if (!this.pending.has(interaction.id)) return;
          this.pending.delete(interaction.id);
          if (entry.timer) clearTimeout(entry.timer);
          signal?.removeEventListener('abort', onAbort);
          const by = outcome.kind === 'reply' ? outcome.by.label : undefined;
          for (const client of entry.delivered.values()) {
            client.send({
              type: 'interaction-resolved',
              interactionId: interaction.id,
              ...(by ? { by } : {}),
            });
          }
          resolve(outcome);
        },
      };
      this.pending.set(interaction.id, entry);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.deliver(entry);
    });
  }

  /**
   * Accept a reply when the interaction is still pending, the client is one
   * of its current recipients, and the reply matches its kind.
   */
  reply(client: ClientHandle, interactionId: string, reply: InteractionReply): boolean {
    const entry = this.pending.get(interactionId);
    if (!entry) return false;
    if (!entry.audience.recipients().some((recipient) => recipient.id === client.id)) return false;
    if (reply.kind !== 'cancel' && reply.kind !== entry.interaction.kind) return false;
    entry.settle({ kind: 'reply', reply, by: client });
    return true;
  }

  /**
   * Pending interactions for `audience`, marked delivered to `client`. Attach
   * and an SSE open both use this; `RunStream` drops the duplicate by id.
   */
  takeFor(audience: Audience, client: ClientHandle): Interaction[] {
    const found: Interaction[] = [];
    for (const entry of this.pending.values()) {
      if (entry.audience !== audience) continue;
      entry.delivered.set(client.id, client);
      found.push(entry.interaction);
    }
    return found;
  }

  /** Count of interactions waiting for `audience`. */
  countFor(audience: Audience): number {
    let count = 0;
    for (const entry of this.pending.values()) if (entry.audience === audience) count++;
    return count;
  }

  /** Re-evaluate recipients and timers after any attach, detach, or disconnect. */
  refresh(): void {
    for (const entry of [...this.pending.values()]) this.deliver(entry);
  }

  /** Fail every pending interaction, for example at shutdown. */
  abortAll(): void {
    for (const entry of [...this.pending.values()]) entry.settle({ kind: 'aborted' });
  }

  private deliver(entry: Pending): void {
    const recipients = entry.audience.recipients().filter((client) => !client.closed);
    const current = new Set(recipients.map((client) => client.id));
    for (const id of [...entry.delivered.keys()]) {
      if (!current.has(id)) entry.delivered.delete(id);
    }
    for (const client of recipients) {
      if (entry.delivered.has(client.id)) continue;
      entry.delivered.set(client.id, client);
      client.send({ type: 'interaction', interaction: entry.interaction });
    }
    if (recipients.length > 0) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = undefined;
      return;
    }
    if (entry.timer) return;
    entry.timer = setTimeout(() => entry.settle({ kind: 'timeout' }), this.options.timeoutMs());
    entry.timer.unref?.();
  }
}
