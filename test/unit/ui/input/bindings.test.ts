import { describe, expect, it, vi } from 'vitest';
import { dispatchKey, KEY_BINDINGS } from '../../../../src/ui/input/bindings.js';
import type { KeyInput } from '../../../../src/ui/input/keymap.js';
import { PALETTE_COMMANDS } from '../../../../src/ui/menu/palette.js';

function key(name: string, overrides: Partial<KeyInput> = {}): KeyInput {
  return { name, ctrl: false, meta: false, shift: false, sequence: '', ...overrides };
}

describe('key binding table', () => {
  it('describes every row once', () => {
    for (const row of KEY_BINDINGS) {
      expect(row.keys.trim()).not.toBe('');
      expect(row.description.trim()).not.toBe('');
    }
    const keys = KEY_BINDINGS.map((row) => row.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('defines every action once', () => {
    const actions = KEY_BINDINGS.flatMap((row) => ('chords' in row ? Object.keys(row.chords) : []));
    expect(new Set(actions).size).toBe(actions.length);
  });

  it('documents the session tab shortcuts', () => {
    expect(KEY_BINDINGS.map((row) => row.keys)).toEqual(
      expect.arrayContaining(['Ctrl+Tab', 'Alt+1…9']),
    );
  });

  it('keeps /help in the command list as the shortcut reference entry', () => {
    expect(PALETTE_COMMANDS.some((entry) => entry.command === '/help')).toBe(true);
  });

  it('offers the theme picker from the command palette', () => {
    expect(PALETTE_COMMANDS.some((entry) => entry.command === '/themes')).toBe(true);
  });
});

describe('dispatchKey', () => {
  it('prefers the chord that names more modifiers', () => {
    const next = vi.fn();
    const nextTab = vi.fn();
    const previousTab = vi.fn();
    const handlers = { next, nextTab, previousTab };
    dispatchKey(key('tab', { ctrl: true }), handlers);
    expect(nextTab).toHaveBeenCalledOnce();
    dispatchKey(key('tab', { ctrl: true, shift: true }), handlers);
    expect(previousTab).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it('leaves a key that no handler claims', () => {
    const left = vi.fn(() => false);
    expect(dispatchKey(key('left'), { left })).toBe(false);
    expect(left).toHaveBeenCalledOnce();
    expect(dispatchKey(key('right'), { left })).toBe(false);
  });

  it('passes the position of the matched chord', () => {
    const selectTab = vi.fn();
    expect(dispatchKey(key('3', { meta: true, sequence: '\x1b3' }), { selectTab })).toBe(true);
    expect(selectTab).toHaveBeenCalledWith(2);
  });
});
