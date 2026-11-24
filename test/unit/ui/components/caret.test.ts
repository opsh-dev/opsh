import { describe, expect, it } from 'vitest';
import { CARET_STYLE, caretColor, caretProps } from '../../../../src/ui/components/Caret.js';
import { themes } from '../../../../src/ui/theme.js';

describe('caret', () => {
  it('paints every native editor cursor with the base text color', () => {
    for (const entry of themes()) {
      expect(caretColor(entry.model)).toBe(entry.model.text.base);
      expect(caretProps(entry.model).cursorColor).toBe(entry.model.text.base);
    }
  });

  it('uses one blinking block style for every editor', () => {
    for (const entry of themes()) {
      expect(caretProps(entry.model).cursorStyle).toEqual({
        style: 'block',
        blinking: true,
      });
    }
    expect(CARET_STYLE).toEqual({ style: 'block', blinking: true });
  });

  it('keeps selection on the accent hue', () => {
    for (const entry of themes()) {
      expect(caretProps(entry.model).selectionBg).toBe(entry.model.hue.accent[200]);
      expect(caretProps(entry.model).selectionFg).toBe(entry.model.background.base);
    }
  });
});
