import { describe, expect, it } from 'vitest';
import { matchesChord, typedText, type KeyInput } from '../../../../src/ui/input/keymap.js';

function key(name: string, overrides: Partial<KeyInput> = {}): KeyInput {
  return { name, ctrl: false, meta: false, shift: false, sequence: '', ...overrides };
}

describe('typedText', () => {
  it('returns printable text only', () => {
    expect(typedText(key('a', { sequence: 'a' }))).toBe('a');
    expect(typedText(key('é', { sequence: 'é' }))).toBe('é');
    expect(typedText(key('space', { sequence: ' ' }))).toBe(' ');
    for (const named of [
      key('up', { sequence: '\x1b[A' }),
      key('return', { sequence: '\r' }),
      key('linefeed', { sequence: '\n' }),
      key('backspace', { sequence: '\x7f' }),
      key('c', { ctrl: true, sequence: '\x03' }),
      key('p', { meta: true, sequence: '\x1bp' }),
    ]) {
      expect(typedText(named), named.name).toBe('');
    }
  });
});

describe('matchesChord', () => {
  it('matches a character only without Ctrl or Alt', () => {
    expect(matchesChord('y', key('y', { sequence: 'y' }))).toBe(true);
    expect(matchesChord('y', key('y', { shift: true, sequence: 'Y' }))).toBe(false);
    expect(matchesChord('y', key('y', { ctrl: true, sequence: '\x19' }))).toBe(false);
    expect(matchesChord('y', key('y', { meta: true, sequence: '\x1by' }))).toBe(false);
  });

  it('requires the modifiers that a chord names', () => {
    expect(matchesChord('ctrl+p', key('p', { ctrl: true, sequence: '\x10' }))).toBe(true);
    expect(matchesChord('ctrl+p', key('p', { sequence: 'p' }))).toBe(false);
    expect(matchesChord('shift+tab', key('tab'))).toBe(false);
    expect(matchesChord('shift+tab', key('tab', { shift: true }))).toBe(true);
    expect(matchesChord('alt+1', key('1', { meta: true, sequence: '\x1b1' }))).toBe(true);
  });

  it('accepts a line feed as Enter', () => {
    expect(matchesChord('return', key('return', { sequence: '\r' }))).toBe(true);
    expect(matchesChord('return', key('linefeed', { sequence: '\n' }))).toBe(true);
  });
});
