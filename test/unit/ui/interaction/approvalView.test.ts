import { describe, expect, it } from 'vitest';
import {
  answerChoiceLines,
  answerChoiceMaxRows,
  approvalDialogLayout,
  approvalDialogWidth,
} from '../../../../src/ui/interaction/approvalView.js';

describe('answer chooser limits', () => {
  it('reserves space for the answer chooser and custom input', () => {
    expect(answerChoiceMaxRows(30)).toBe(23);
    expect(answerChoiceMaxRows(30, { multiHost: true })).toBe(22);
    expect(answerChoiceMaxRows(10, { editing: true })).toBe(2);
  });

  it('shrinks to the real choice count so the question keeps a readable viewport', () => {
    expect(answerChoiceMaxRows(30, { choices: 4 })).toBe(5);
    expect(answerChoiceMaxRows(30, { choices: 20 })).toBe(12);
    expect(answerChoiceMaxRows(30, { multiHost: true, choices: 2 })).toBe(3);
  });

  it('grows for a wrapped answer without exceeding the dialog cap', () => {
    expect(answerChoiceMaxRows(30, { choices: 2, lines: 6 })).toBe(6);
    expect(answerChoiceMaxRows(30, { choices: 20, lines: 40 })).toBe(12);
  });

  it('counts the wrapped answer options and custom row', () => {
    expect(answerChoiceLines(['short', 'x'.repeat(100)], 120)).toBe(4);
    expect(answerChoiceLines(['short'], 120)).toBe(2);
  });
});

describe('approval dialog layout', () => {
  it('caps the dialog width and shrinks it to short details', () => {
    expect(approvalDialogWidth(120)).toBe(88);
    expect(approvalDialogWidth(80)).toBe(76);
    const layout = approvalDialogLayout(120, 30, 'one\ntwo');
    expect(layout.dialogWidth).toBe(88);
    expect(layout.viewport).toEqual({ width: 80, rows: 2 });
    expect(layout.maxScroll).toBe(0);
  });

  it('uses the remaining height and reports the scrollable range', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const layout = approvalDialogLayout(80, 30, text);
    expect(layout.viewport).toEqual({ width: 68, rows: 24 });
    expect(layout.totalLines).toBe(40);
    expect(layout.maxScroll).toBe(16);
  });

  it('reserves rows for the multi-host warning and answer chooser', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    expect(approvalDialogLayout(80, 30, text, { multiHost: true, answerRows: 4 }).viewport.rows).toBe(19);
  });

  it('reserves one row for a session subtitle', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    expect(approvalDialogLayout(80, 30, text, { subtitle: true }).viewport.rows).toBe(23);
    expect(approvalDialogLayout(80, 30, text, { subtitle: true, answerRows: 4 }).viewport.rows).toBe(19);
    expect(answerChoiceMaxRows(30, { subtitle: true })).toBe(22);
  });
});
