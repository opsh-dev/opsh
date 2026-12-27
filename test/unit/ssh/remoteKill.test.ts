import { describe, expect, it } from 'vitest';
import { parseElapsed } from '../../../src/ssh/remoteKill.js';

describe('parseElapsed', () => {
  it.each([
    ['    PID     ELAPSED\n     42       00:03\n', 3],
    ['PID   ELAPSED\n    1  0:15\n   42  125:01\n', 7_501],
    ['  PID ELAPSED\n   42 01:02:03\n', 3_723],
    ['  PID ELAPSED\n   42 2-01:00:00\n', 176_400],
  ])('reads the elapsed time of the pid from %j', (output, seconds) => {
    expect(parseElapsed(output, 42)).toBe(seconds);
  });

  it('returns nothing when the pid is not listed', () => {
    expect(parseElapsed('  PID ELAPSED\n  142 00:03\n', 42)).toBeUndefined();
    expect(parseElapsed('', 42)).toBeUndefined();
  });
});
