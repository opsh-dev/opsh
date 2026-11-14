import { describe, expect, it } from 'vitest';
import { parseWheelEvents } from '../../src/ui/mouse.js';

describe('mouse wheel parser', () => {
  it('parses vertical wheel events', () => {
    expect(parseWheelEvents('\x1b[<64;10;20M').directions).toEqual([-1]);
    expect(parseWheelEvents('\x1b[<65;10;20M').directions).toEqual([1]);
    expect(parseWheelEvents('\x1b[<64;10;20M\x1b[<65;10;20M').directions).toEqual([-1, 1]);
  });

  it('ignores clicks, motion, and horizontal wheel events', () => {
    expect(parseWheelEvents('\x1b[<0;10;20M').directions).toEqual([]);
    expect(parseWheelEvents('\x1b[<35;10;20M').directions).toEqual([]);
    expect(parseWheelEvents('\x1b[<66;10;20M').directions).toEqual([]);
    expect(parseWheelEvents('\x1b[<67;10;20M').directions).toEqual([]);
  });

  it('handles a wheel sequence split across reads', () => {
    const first = parseWheelEvents('\x1b[<64;10');
    expect(first.directions).toEqual([]);
    expect(first.carry).toBe('\x1b[<64;10');

    const second = parseWheelEvents(';20M', first.carry);
    expect(second.directions).toEqual([-1]);
    expect(second.carry).toBe('');
  });

  it('does not hold back normal keyboard escape sequences', () => {
    expect(parseWheelEvents('\x1b[A')).toEqual({ carry: '', directions: [] });
    expect(parseWheelEvents('abc')).toEqual({ carry: '', directions: [] });
  });

  it('keeps only a trailing partial mouse sequence', () => {
    const parsed = parseWheelEvents('typed\x1b[<65;1;2');
    expect(parsed.directions).toEqual([]);
    expect(parsed.carry).toBe('\x1b[<65;1;2');
  });
});
