import { expect, it } from 'vitest';
import { DaemonRun } from '../../../src/server/runs.js';

it('replays only the latest progress of each transfer', () => {
  const run = new DaemonRun({ approvals: { kind: 'interactive' } } as never, {} as never, { id: 'run' } as never);
  const progress = (host: string, done: number): void =>
    run.push({ type: 'tool-event', event: { type: 'host-progress', callId: 'c', host, done, total: 9 } });
  progress('a', 1);
  progress('b', 2);
  progress('a', 3);
  expect(run.replay(0).events.map(({ event }) => event)).toMatchObject([
    { event: { host: 'b', done: 2 } },
    { event: { host: 'a', done: 3 } },
  ]);
  expect(run.replay(0).truncated).toBe(false);
});
