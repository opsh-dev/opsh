import { describe, expect, it } from 'vitest';
import { KEY_BINDINGS } from '../../../../src/ui/input/help.js';
import { PALETTE_COMMANDS } from '../../../../src/ui/menu/palette.js';

describe('help overlay', () => {
  it('lists the main shortcuts with descriptions', () => {
    expect(KEY_BINDINGS.length).toBeGreaterThan(10);
    for (const binding of KEY_BINDINGS) {
      expect(binding.keys.trim()).not.toBe('');
      expect(binding.description.trim()).not.toBe('');
    }
  });

  it('does not repeat shortcut entries', () => {
    const keys = KEY_BINDINGS.map((binding) => binding.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps /help in the command list as the shortcut reference entry', () => {
    expect(PALETTE_COMMANDS.some((entry) => entry.command === '/help')).toBe(true);
  });

  it('offers the theme picker from the command palette', () => {
    expect(PALETTE_COMMANDS.some((entry) => entry.command === '/themes')).toBe(true);
  });
});
