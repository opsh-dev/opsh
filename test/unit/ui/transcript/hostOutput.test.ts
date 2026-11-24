import { describe, expect, it } from 'vitest';
import {
  appendHostChunk,
  capHostOutput,
  MAX_TRANSCRIPT_OUTPUT_CHARS,
} from '../../../../src/ui/transcript/hostOutput.js';

describe('transcript host output cap', () => {
  it('leaves short output untouched', () => {
    expect(capHostOutput('ok')).toBe('ok');
    expect(appendHostChunk('a', 'b')).toBe('ab');
  });

  it('keeps a head and tail with an omission note', () => {
    const text = `${'A'.repeat(MAX_TRANSCRIPT_OUTPUT_CHARS)}${'B'.repeat(10_000)}`;
    const capped = capHostOutput(text);
    expect(capped).toContain('characters omitted from the transcript');
    expect(capped.startsWith('A')).toBe(true);
    expect(capped.endsWith('B')).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_OUTPUT_CHARS + 200);
  });

  it('stops appending live chunks once the cap is reached', () => {
    const current = 'x'.repeat(MAX_TRANSCRIPT_OUTPUT_CHARS);
    expect(appendHostChunk(current, 'more')).toBe(current);
  });

  it('caps an oversized live chunk instead of growing without bound', () => {
    const chunk = 'y'.repeat(MAX_TRANSCRIPT_OUTPUT_CHARS + 100);
    const capped = appendHostChunk('', chunk);
    expect(capped.length).toBeLessThan(chunk.length);
    expect(capped).toContain('characters omitted from the transcript');
  });
});
