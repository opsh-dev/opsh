import { describe, expect, it } from 'vitest';
import {
  GLYPHS,
  OVERLAY,
  menuWidth,
  overlayBodyRows,
  overlayContentWidth,
  overlayWidth,
  panelWidth,
} from '../../../src/ui/design.js';
import { computeLayout } from '../../../src/ui/layout.js';

describe('design system constants', () => {
  it('clamps overlays to the pane and the shared maximum', () => {
    expect(overlayWidth(120, OVERLAY.menuWidth)).toBe(OVERLAY.menuWidth);
    expect(overlayWidth(40, OVERLAY.menuWidth)).toBe(36);
    expect(overlayWidth(8, OVERLAY.menuWidth)).toBe(OVERLAY.minWidth);
    expect(panelWidth(120)).toBe(OVERLAY.listWidth);
    expect(panelWidth(40)).toBe(36);
  });

  it('fits the main window and overlays at 80x24', () => {
    const layout = computeLayout(80, 24);
    expect(layout.appWidth).toBe(80);
    expect(layout.transcriptWidth).toBeGreaterThanOrEqual(12);
    expect(overlayWidth(layout.transcriptWidth, OVERLAY.menuWidth)).toBeLessThanOrEqual(
      layout.transcriptWidth,
    );
    expect(overlayWidth(layout.transcriptWidth, OVERLAY.listWidth)).toBeLessThanOrEqual(
      layout.transcriptWidth,
    );
    expect(layout.bodyHeight).toBeGreaterThan(0);
  });

  it('derives overlay content and menu widths from shared tokens', () => {
    expect(overlayContentWidth(OVERLAY.menuWidth)).toBe(OVERLAY.menuWidth - 4);
    expect(overlayContentWidth(2)).toBe(1);
    expect(menuWidth(120, 10)).toBe(OVERLAY.menuMinWidth);
    expect(menuWidth(120, 40)).toBe(44);
    expect(menuWidth(120, 500)).toBe(OVERLAY.menuWidth);
    expect(menuWidth(20, 40)).toBe(16);
    expect(menuWidth(4, 40)).toBe(OVERLAY.minWidth);
  });

  it('budgets overlay rows from shared chrome', () => {
    expect(overlayBodyRows(20, { subtitle: true, footer: true })).toBe(15);
    expect(overlayBodyRows(20, { subtitle: true, footer: true, extra: 1 })).toBe(14);
    expect(overlayBodyRows(20)).toBe(17);
    // Never return a negative body on a tiny terminal.
    expect(overlayBodyRows(1, { subtitle: true, footer: true })).toBe(1);
  });

  it('uses a single-cell glyph set for operational markers', () => {
    for (const glyph of [
      GLYPHS.brand,
      GLYPHS.cursor,
      GLYPHS.target,
      GLYPHS.connected,
      GLYPHS.connecting,
      GLYPHS.reconnecting,
      GLYPHS.idle,
      GLYPHS.failed,
      GLYPHS.blocked,
      GLYPHS.expand,
      GLYPHS.collapse,
      GLYPHS.plan,
      GLYPHS.assistant,
      GLYPHS.notice,
      GLYPHS.mask,
      GLYPHS.swatch,
      GLYPHS.dash,
      GLYPHS.reconnect,
      GLYPHS.rule,
    ]) {
      expect([...glyph]).toHaveLength(1);
      expect(glyph.codePointAt(0)).toBeLessThan(0x1f000);
    }
  });
});
