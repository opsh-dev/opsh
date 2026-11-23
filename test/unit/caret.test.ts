import { describe, expect, it } from 'vitest';
import { CARET_STYLE, caretColor, caretProps } from '../../src/ui/components/Caret.js';
import { THEMES } from '../../src/ui/theme.js';

describe('caret', () => {
  it('paints every native editor cursor with the primary text color', () => {
    for (const entry of THEMES) {
      expect(caretColor(entry.tokens)).toBe(entry.tokens.text.primary);
      expect(caretProps(entry.tokens).cursorColor).toBe(entry.tokens.text.primary);
    }
  });

  it('uses one blinking block style for every editor', () => {
    for (const entry of THEMES) {
      expect(caretProps(entry.tokens).cursorStyle).toEqual({
        style: 'block',
        blinking: true,
      });
    }
    expect(CARET_STYLE).toEqual({ style: 'block', blinking: true });
  });

  it('keeps selection on the interactive accent', () => {
    for (const entry of THEMES) {
      expect(caretProps(entry.tokens).selectionBg).toBe(entry.tokens.accent.primary);
      expect(caretProps(entry.tokens).selectionFg).toBe(entry.tokens.text.inverse);
    }
  });
});
