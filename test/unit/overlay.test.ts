import { describe, expect, it } from 'vitest';
import { OVERLAY, listCounter, moreLabel, overlayContentWidth } from '../../src/ui/design.js';
import {
  formLabelColumns,
  formValueWidth,
} from '../../src/ui/components/FormField.js';
import { overlayToneColor, riskTone, themes } from '../../src/ui/theme.js';

describe('overlay consistency helpers', () => {
  it('formats list counters and hides them for one row', () => {
    expect(listCounter(0, 12)).toBe('1/12');
    expect(listCounter(11, 12)).toBe('12/12');
    expect(listCounter(0, 1)).toBe('');
    expect(listCounter(0, 0)).toBe('');
    expect(listCounter(-1, 3)).toBe('1/3');
  });

  it('formats overflow rows the same way everywhere', () => {
    expect(moreLabel('up', 3)).toBe('↑ 3 more');
    expect(moreLabel('down', 1)).toBe('↓ 1 more');
  });

  it('maps command risk to an overlay tone without painting unknown risk as safe', () => {
    expect(riskTone('destructive')).toBe('danger');
    expect(riskTone('modifying')).toBe('warning');
    expect(riskTone('read-only')).toBe('info');
    expect(riskTone(undefined)).toBe('warning');
    expect(riskTone('something-new')).toBe('warning');
  });

  it('resolves every overlay tone from theme tokens', () => {
    for (const entry of themes()) {
      const theme = entry.model;
      expect(overlayToneColor(theme, 'neutral')).toBe(theme.border.base);
      expect(overlayToneColor(theme, 'accent')).toBe(theme.hue.accent[200]);
      expect(overlayToneColor(theme, 'danger')).toBe(theme.text.feedback.error.base);
      expect(overlayToneColor(theme, 'warning')).toBe(theme.text.feedback.warning.base);
      expect(overlayToneColor(theme, 'info')).toBe(theme.text.feedback.info.base);
    }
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
