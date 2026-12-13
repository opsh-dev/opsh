import { describe, expect, it } from 'vitest';
import type { DaemonClient } from '../../../src/client/client.js';
import { RunStream } from '../../../src/client/runStream.js';
import type { AttachResult, EventEnvelope, RunInfo } from '../../../src/protocol/types.js';

type Listener = Parameters<DaemonClient['watchRun']>[1];

const run = (status: RunInfo['status']): RunInfo => ({ id: 'r1', status }) as RunInfo;
const envelope = (seq: number): EventEnvelope =>
  ({ runId: 'r1', seq, event: { type: 'notice', text: String(seq) } }) as unknown as EventEnvelope;

function fakeClient(attach: (listener: Listener) => Promise<AttachResult>): {
  client: DaemonClient;
  listener: () => Listener;
} {
  let current: Listener | undefined;
  const client = {
    closed: false,
    watchRun: (_id: string, listener: Listener) => {
      current = listener;
      return () => {
        current = undefined;
      };
    },
    request: (method: string) => {
      if (method === 'run.attach') return attach(current!);
      return Promise.resolve(undefined);
    },
  } as unknown as DaemonClient;
  return { client, listener: () => current! };
}

describe('run stream', () => {
  it('holds live events during attach and drops duplicates of the replay', async () => {
    const seen: number[] = [];
    const ended: RunInfo[] = [];
    const { client, listener } = fakeClient(async (live) => {
      // Live events race the replay: 2 duplicates it, 4 is new.
      live.event(envelope(2));
      live.event(envelope(4));
      return { run: run('running'), events: [envelope(1), envelope(2), envelope(3)], truncated: false, interactions: [] };
    });
    const stream = new RunStream(client, 'r1', {
      event: (item) => seen.push(item.seq),
      end: (info) => ended.push(info),
      interaction: () => {},
      resolved: () => {},
    });
    await stream.attach();
    listener().event(envelope(4));
    listener().event(envelope(5));
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(stream.sequence).toBe(5);
    listener().end(run('succeeded'));
    expect(ended.map((info) => info.status)).toEqual(['succeeded']);
  });

  it('finishes from the attach result when the run already ended', async () => {
    const ended: RunInfo[] = [];
    const { client } = fakeClient(async () => ({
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
  });
});

describe('run stream with parked events', () => {
  it('delivers a run that ended before the stream was created, after the caller is wired up', async () => {
    const seen: number[] = [];
    const ended: RunInfo[] = [];
    let unwatched = 0;
    const client = {
      closed: false,
      // The client replays parked events synchronously, including the end.
      watchRun: (_id: string, listener: Listener) => {
        listener.event(envelope(1));
        listener.end(run('completed'));
        return () => {
          unwatched++;
        };
      },
      request: () => Promise.resolve(undefined),
    } as unknown as DaemonClient;
    new RunStream(client, 'r1', {
      event: (item) => seen.push(item.seq),
      end: (info) => ended.push(info),
      interaction: () => {},
      resolved: () => {},
    });
    // Nothing is delivered inside the constructor.
    expect(ended).toEqual([]);
    await Promise.resolve();
    expect(seen).toEqual([1]);
    expect(ended.map((info) => info.status)).toEqual(['completed']);
    expect(unwatched).toBe(1);
  });
});
