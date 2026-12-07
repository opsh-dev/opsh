import { describe, expect, it } from 'vitest';
import {
  promptTextWidth,
  wrappedLineCount,
  wrappedWordLineCount,
} from '../../../../src/ui/input/promptText.js';

describe('text wrapping', () => {
  it('counts hard-wrapped visual rows', () => {
    expect(wrappedLineCount('abcdefghij', 4)).toBe(3);
    expect(wrappedLineCount('a\n\nb', 10)).toBe(3);
    expect(wrappedLineCount('', 10)).toBe(1);
  });

  it('counts word-wrapped visual rows', () => {
    expect(wrappedWordLineCount('hello world', 5)).toBe(2);
    expect(wrappedWordLineCount('abcdefghij', 4)).toBe(3);
    expect(wrappedWordLineCount('abc defghij', 5)).toBe(3);
    expect(wrappedWordLineCount('one\ntwo', 10)).toBe(2);
    expect(wrappedWordLineCount('', 10)).toBe(1);
  });

  it('derives the prompt text width from the box width', () => {
    expect(promptTextWidth(80)).toBe(74);
    expect(promptTextWidth(12)).toBe(10);
  });
});
