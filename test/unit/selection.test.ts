import { describe, expect, it } from 'vitest';
import type { TranscriptItem } from '../../src/ui/AppController.js';
import {
  extractSelection,
  extractTextSelection,
  highlightLine,
  normalizeSelection,
  normalizeTextSelection,
  selectionColumns,
} from '../../src/ui/selection.js';
import { buildTranscriptModel } from '../../src/ui/transcriptLines.js';
import { groupTranscript } from '../../src/ui/transcriptLayout.js';

const paragraph =
  'This is a long paragraph that should wrap across several terminal rows so we can test unwrapping behavior.';

function model(items: TranscriptItem[], width = 40) {
  return buildTranscriptModel(groupTranscript(items), width, false);
}

describe('transcript selection', () => {
  it('normalizes a backwards drag', () => {
    expect(
      normalizeSelection({
        anchor: { line: 3, column: 9 },
        focus: { line: 1, column: 2 },
      }),
    ).toEqual({ start: { line: 1, column: 2 }, end: { line: 3, column: 9 } });
  });

  it('copies logical text instead of the wrapped terminal rows', () => {
    const transcript = model([{ id: 'a', kind: 'assistant', text: paragraph, at: 0 }]);
    const start = transcript.lines.findIndex((line) =>
      line.spans.some((part) => part.text.includes('This is')),
    );
    const text = extractSelection(transcript.lines, {
      anchor: { line: start, column: 2 },
      focus: { line: transcript.lines.length - 1, column: 40 },
    });
    expect(text).toBe(paragraph);
  });

  it('joins soft wraps inside padded panels without extra spaces', () => {
    const transcript = model([
      { id: 'p', kind: 'plan', text: paragraph, at: 0, status: 'draft' },
    ], 50);
    const start = transcript.lines.findIndex((line) =>
      line.spans.some((part) => part.text.includes('This is')),
    );
    const text = extractSelection(transcript.lines, {
      anchor: { line: start, column: 2 },
      focus: { line: transcript.lines.length - 2, column: 50 },
    });
    expect(text).toBe(paragraph);
  });

  it('skips rails and other UI decoration', () => {
    const transcript = model([
      { id: 'u', kind: 'user', text: 'hello world', at: 0 },
    ]);
    expect(
      extractSelection(transcript.lines, {
        anchor: { line: 0, column: 0 },
        focus: { line: 1, column: 20 },
      }),
    ).toBe('hello world');
  });

  it('copies partial rows by display columns', () => {
    const transcript = model([
      { id: 'u', kind: 'user', text: 'hello world', at: 0 },
    ]);
    expect(
      extractSelection(transcript.lines, {
        anchor: { line: 1, column: 2 },
        focus: { line: 1, column: 7 },
      }),
    ).toBe('hello');
  });

  it('reports and applies the selected columns for highlighting', () => {
    const transcript = model([
      { id: 'u', kind: 'user', text: 'hello world', at: 0 },
    ]);
    const line = transcript.lines[1]!;
    expect(selectionColumns({ anchor: { line: 1, column: 2 }, focus: { line: 1, column: 7 } }, 1, 13)).toEqual([2, 7]);
    const highlighted = highlightLine(line, 2, 7);
    expect(highlighted.filter((part) => part.inverse).map((part) => part.text).join('')).toBe('hello');
  });

  it('does not highlight rows outside the selection', () => {
    const transcript = model([
      { id: 'u', kind: 'user', text: 'hello world', at: 0 },
    ]);
    expect(
      selectionColumns({ anchor: { line: 0, column: 0 }, focus: { line: 0, column: 4 } }, 1, 13),
    ).toBeUndefined();
  });
});

describe('prompt text selection', () => {
  it('normalizes a backwards prompt drag', () => {
    expect(normalizeTextSelection({ anchor: 9, focus: 2 })).toEqual({ start: 2, end: 9 });
  });

  it('extracts by code-point offsets', () => {
    expect(extractTextSelection('hello world', { anchor: 6, focus: 11 })).toBe('world');
    expect(extractTextSelection('a\nb', { anchor: 0, focus: 3 })).toBe('a\nb');
  });
});
