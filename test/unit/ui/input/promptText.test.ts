import { describe, expect, it } from 'vitest';
import { promptTextWidth, wrappedLineCount } from '../../../../src/ui/input/promptText.js';

describe('text wrapping', () => {
  it('counts hard-wrapped visual rows', () => {
    expect(wrappedLineCount('abcdefghij', 4)).toBe(3);
    expect(wrappedLineCount('a\n\nb', 10)).toBe(3);
    expect(wrappedLineCount('', 10)).toBe(1);
  });

  it('derives the prompt text width from the box width', () => {
    expect(promptTextWidth(80)).toBe(74);
    expect(promptTextWidth(12)).toBe(10);
  });
});
