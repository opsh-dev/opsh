import { describe, expect, it } from 'vitest';
import {
  GLYPHS,
  HINTS,
  OVERLAY,
  hintText,
  keyHint,
  overlayWidth,
  panelWidth,
} from '../../src/ui/design.js';
import { computeLayout } from '../../src/ui/layout.js';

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
    expect(layout.appWidth).toBe(78);
    expect(layout.transcriptWidth).toBeGreaterThanOrEqual(12);
    expect(overlayWidth(layout.transcriptWidth, OVERLAY.menuWidth)).toBeLessThanOrEqual(
      layout.transcriptWidth,
    );
    expect(overlayWidth(layout.transcriptWidth, OVERLAY.listWidth)).toBeLessThanOrEqual(
      layout.transcriptWidth,
    );
    expect(layout.bodyHeight).toBeGreaterThan(0);
  });

  it('formats key hints consistently', () => {
    expect(keyHint('Esc', 'close')).toBe('Esc close');
    expect(hintText([HINTS.move, HINTS.select])).toBe('↑/↓ move · Enter select');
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
    ]) {
      expect([...glyph]).toHaveLength(1);
      expect(glyph.codePointAt(0)).toBeLessThan(0x1f000);
    }
  });
});
