import { afterEach, expect, it, vi } from 'vitest';
import { headlessEventPrinter } from '../../../src/cli/eventPrinter.js';

afterEach(() => vi.restoreAllMocks());

it('prints transfer progress at most every 10 percent per host', () => {
  const lines: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => lines.push(String(text)) > 0);
  const print = headlessEventPrinter({ json: false });
  for (const [host, done] of [['a', 5], ['a', 12], ['b', 15], ['a', 14], ['a', 40]] as const) {
    print({
      runId: 'run',
      seq: 1,
      event: { type: 'tool-event', event: { type: 'host-progress', callId: 'c', host, done, total: 100 } },
    });
  }
  expect(lines).toEqual(['[a] 12 B of 100 B, 12%\n', '[b] 15 B of 100 B, 15%\n', '[a] 40 B of 100 B, 40%\n']);
});
