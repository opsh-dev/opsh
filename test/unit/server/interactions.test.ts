import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest } from '../../../src/core/types.js';
import type { ServerMessage } from '../../../src/protocol/types.js';
import { InteractionBroker, type Audience } from '../../../src/server/interactions.js';
import type { ClientHandle } from '../../../src/server/types.js';

function fakeClient(id: string): ClientHandle & { sent: ServerMessage[] } {
  const sent: ServerMessage[] = [];
  return {
    id,
    kind: 'tui',
    label: `tui ${id}`,
    closed: false,
    sent,
    send: (message: ServerMessage) => {
      sent.push(message);
    },
    sendFrame: () => {},
  } as ClientHandle & { sent: ServerMessage[] };
}

const request = { kind: 'command', title: 'Run', detail: 'touch x', risk: 'modifying', hosts: ['web1'] } as unknown as ApprovalRequest;

function audienceOf(list: ClientHandle[]): Audience {
  return { recipients: () => list };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('interaction broker', () => {
  it('delivers to the audience and accepts the first valid reply', async () => {
    const broker = new InteractionBroker({ timeoutMs: () => 1_000 });
    const a = fakeClient('a');
    const b = fakeClient('b');
    const outcome = broker.request({ kind: 'approval', request }, audienceOf([a, b]));
    const delivered = a.sent[0];
    expect(delivered?.type).toBe('interaction');
    const id = delivered?.type === 'interaction' ? delivered.interaction.id : '';
    expect(b.sent).toHaveLength(1);

    // A reply of the wrong kind is refused.
    expect(broker.reply(a, id, { kind: 'secret', secret: 'x' })).toBe(false);
    expect(broker.reply(b, id, { kind: 'approval', decision: { approved: true } })).toBe(true);
    expect(broker.reply(a, id, { kind: 'approval', decision: { approved: false } })).toBe(false);
    await expect(outcome).resolves.toMatchObject({ kind: 'reply', by: { id: 'b' } });
    expect(a.sent.at(-1)).toMatchObject({ type: 'interaction-resolved', interactionId: id, by: 'tui b' });
  });

  it('refuses a reply from a client outside the audience', async () => {
    const broker = new InteractionBroker({ timeoutMs: () => 1_000 });
    const member = fakeClient('member');
    const outsider = fakeClient('outsider');
    const outcome = broker.request({ kind: 'approval', request }, audienceOf([member]));
    const message = member.sent[0];
    const id = message?.type === 'interaction' ? message.interaction.id : '';
    expect(broker.reply(outsider, id, { kind: 'approval', decision: { approved: true } })).toBe(false);
    broker.abortAll();
    await expect(outcome).resolves.toEqual({ kind: 'aborted' });
  });

  it('times out with no recipient and re-delivers when one attaches', async () => {
    vi.useFakeTimers();
    const broker = new InteractionBroker({ timeoutMs: () => 1_000 });
    const members: ClientHandle[] = [];
    const outcome = broker.request({ kind: 'approval', request }, audienceOf(members));
    await vi.advanceTimersByTimeAsync(500);
    const late = fakeClient('late');
    members.push(late);
    broker.refresh();
    expect(late.sent[0]?.type).toBe('interaction');
    // A recipient stops the clock.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(broker.countFor(audienceOf(members))).toBe(0);
    members.length = 0;
    broker.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(outcome).resolves.toEqual({ kind: 'timeout' });
  });

  it('settles as aborted when the run is cancelled', async () => {
    const broker = new InteractionBroker({ timeoutMs: () => 1_000 });
    const controller = new AbortController();
    const outcome = broker.request({ kind: 'approval', request }, audienceOf([fakeClient('a')]), controller.signal);
    controller.abort();
    await expect(outcome).resolves.toEqual({ kind: 'aborted' });
  });

  it('hands pending interactions to an attaching client', () => {
    const broker = new InteractionBroker({ timeoutMs: () => 1_000 });
    const audience = audienceOf([]);
    void broker.request({ kind: 'approval', request }, audience);
    const client = fakeClient('c');
    expect(broker.takeFor(audience, client)).toHaveLength(1);
    expect(broker.countFor(audience)).toBe(1);
    broker.abortAll();
    expect(client.sent.at(-1)?.type).toBe('interaction-resolved');
  });
});
