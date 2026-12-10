import { describe, expect, it } from 'vitest';
import { OVERLAY, moreLabel, overlayContentWidth } from '../../../../src/ui/design.js';
import {
  formLabelColumns,
  formValueWidth,
} from '../../../../src/ui/components/FormField.js';

describe('overlay consistency helpers', () => {
  it('formats overflow rows the same way everywhere', () => {
    expect(moreLabel('up', 3)).toBe('↑ 3 more');
    expect(moreLabel('down', 1)).toBe('↓ 1 more');
  });

  it('fits a form row exactly inside the overlay content width', () => {
    for (const width of [OVERLAY.listWidth, 76, 40]) {
      const content = overlayContentWidth(width);
      const labelWidth = 10;
      // Label column + value box (value plus one column of padding per side).
      expect(formLabelColumns(labelWidth) + formValueWidth(content, labelWidth) + 2).toBe(
        content,
      );
    }
    // Never collapse the value on a tiny dialog.
    expect(formValueWidth(8, 10)).toBe(4);
  });
});
