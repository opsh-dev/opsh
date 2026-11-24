import { describe, expect, it } from 'vitest';
import { normalizeKey, type KeyInput } from '../../../../src/ui/input/keymap.js';

function key(overrides: Partial<KeyInput>): KeyInput {
  return {
    name: '',
    ctrl: false,
    meta: false,
    shift: false,
    sequence: '',
    ...overrides,
  };
}

describe('OpenTUI key normalization', () => {
  it('maps printable keys to their sequence', () => {
    expect(normalizeKey(key({ name: 'a', sequence: 'a' })).input).toBe('a');
    expect(normalizeKey(key({ name: 'space', sequence: ' ' })).input).toBe(' ');
    expect(normalizeKey(key({ name: 'linefeed', sequence: '\n' })).input).toBe('\n');
  });

  it('maps ctrl chords to the lower-case key name', () => {
    const parsed = normalizeKey(key({ name: 'c', ctrl: true, sequence: '\x03' }));
    expect(parsed.input).toBe('c');
    expect(parsed.key.ctrl).toBe(true);
  });

  it('maps named keys without treating their escape sequences as text', () => {
    expect(normalizeKey(key({ name: 'up', sequence: '\x1b[A' }))).toMatchObject({
      input: '',
      key: { upArrow: true },
    });
    expect(normalizeKey(key({ name: 'pageup', sequence: '\x1b[5~' }))).toMatchObject({
      input: '',
      key: { pageUp: true },
    });
    expect(normalizeKey(key({ name: 'return', sequence: '\r' }))).toMatchObject({
      input: '',
      key: { return: true },
    });
  });

  it('keeps shift and meta modifiers', () => {
    const parsed = normalizeKey(key({ name: 'p', meta: true, sequence: '\x1bp' }));
    expect(parsed.input).toBe('p');
    expect(parsed.key).toMatchObject({ meta: true, shift: false });
    expect(normalizeKey(key({ name: 'tab', shift: true, sequence: '\t' })).key).toMatchObject({
      tab: true,
      shift: true,
    });
  });
});
