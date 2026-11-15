import { describe, expect, it } from 'vitest';
import { parseMouseEvents, parseWheelEvents } from '../../src/ui/mouse.js';

describe('mouse event parser', () => {
  it('parses button presses, drags, and releases', () => {
    const parsed = parseMouseEvents(
      '\x1b[<0;10;20M\x1b[<32;12;21M\x1b[<0;13;22m',
    );
    expect(parsed.events).toEqual([
      { action: 'press', button: 'left', x: 10, y: 20, shift: false, alt: false, ctrl: false },
      { action: 'drag', button: 'left', x: 12, y: 21, shift: false, alt: false, ctrl: false },
      { action: 'release', button: 'left', x: 13, y: 22, shift: false, alt: false, ctrl: false },
    ]);
  });

  it('reports modifiers so shift-drag can be left to the terminal', () => {
    const [event] = parseMouseEvents('\x1b[<4;1;2M').events;
    expect(event?.shift).toBe(true);
  });

  it('ignores hover motion without a held button', () => {
    expect(parseMouseEvents('\x1b[<35;5;5M').events).toEqual([]);
  });

  it('parses a drag split across reads', () => {
    const first = parseMouseEvents('\x1b[<32;10');
    expect(first.events).toEqual([]);
    expect(first.carry).toBe('\x1b[<32;10');
    const second = parseMouseEvents(';20M', first.carry);
    expect(second.events[0]).toMatchObject({ action: 'drag', x: 10, y: 20 });
  });
});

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
