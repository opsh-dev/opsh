import { describe, expect, it } from 'vitest';
import type { DaemonClient } from '../../../src/client/client.js';
import { RunStream } from '../../../src/client/runStream.js';
import type { AttachResult, EventEnvelope, Interaction, RunInfo } from '../../../src/protocol/types.js';

type Listener = Parameters<DaemonClient['watchRun']>[1];

const run = (status: RunInfo['status']): RunInfo => ({ id: 'r1', status }) as RunInfo;
const envelope = (seq: number): EventEnvelope =>
  ({ runId: 'r1', seq, event: { type: 'notice', text: String(seq) } }) as unknown as EventEnvelope;

function fakeClient(attach: () => Promise<AttachResult>, onSubscribe?: (listener: Listener, fromSeq: number) => void): {
  client: DaemonClient;
  listener: () => Listener;
  subscribedFrom: () => number | undefined;
} {
  let current: Listener | undefined;
  let from: number | undefined;
  const client = {
    closed: false,
    watchRun: (_id: string, listener: Listener) => {
      current = listener;
      return () => {
        current = undefined;
      };
    },
    subscribeRun: (_id: string, fromSeq: number) => {
      from = fromSeq;
      if (current) onSubscribe?.(current, fromSeq);
      return () => {};
    },
    request: (method: string) => {
      if (method === 'run.attach') return attach();
      return Promise.resolve(undefined);
    },
  } as unknown as DaemonClient;
  return { client, listener: () => current!, subscribedFrom: () => from };
}

describe('run stream', () => {
  it('replays the attach snapshot and resumes the SSE feed from the last sequence', async () => {
    const seen: number[] = [];
    const ended: RunInfo[] = [];
    const { client, listener, subscribedFrom } = fakeClient(
      async () => ({
        run: run('running'),
        events: [envelope(1), envelope(2)],
        truncated: false,
        interactions: [],
      }),
      (live) => live.event(envelope(3)),
    );
    const stream = new RunStream(client, 'r1', {
      event: (item) => seen.push(item.seq),
      end: (info) => ended.push(info),
      interaction: () => {},
      resolved: () => {},
    });
    const result = await stream.attach();
    expect(result.events.map((item) => item.seq)).toEqual([1, 2]);
    expect(subscribedFrom()).toBe(2);
    listener().event(envelope(4));
    listener().event(envelope(2));
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(stream.sequence).toBe(4);
    listener().end(run('completed'));
    expect(ended.map((info) => info.status)).toEqual(['completed']);
  });

  it('finishes from the attach result when the run already ended', async () => {
    const ended: RunInfo[] = [];
    const { client, subscribedFrom } = fakeClient(async () => ({
      run: run('failed'),
      events: [envelope(1)],
      truncated: true,
      interactions: [],
    }));
    const stream = new RunStream(client, 'r1', {
      event: () => {},
      end: (info) => ended.push(info),
      interaction: () => {},
      resolved: () => {},
    });
    const result = await stream.attach();
    expect(result.truncated).toBe(true);
    expect(ended.map((info) => info.status)).toEqual(['failed']);
    expect(subscribedFrom()).toBeUndefined();
  });

  it('does not deliver the same interaction twice', async () => {
    const seen: string[] = [];
    const interaction: Interaction = {
      id: 'int_1',
      kind: 'approval',
      request: { kind: 'command', title: 'Run', detail: 'x', risk: 'modifying', hosts: [] },
    } as unknown as Interaction;
    const { client, listener } = fakeClient(
      async () => ({
        run: run('running'),
        events: [],
        truncated: false,
        interactions: [interaction],
      }),
      (live) => live.interaction(interaction),
    );
    const stream = new RunStream(client, 'r1', {
      event: () => {},
      end: () => {},
      interaction: (item) => seen.push(item.id),
      resolved: () => {},
    });
    await stream.attach();
    listener().interaction(interaction);
    expect(seen).toEqual(['int_1']);
  });
});
