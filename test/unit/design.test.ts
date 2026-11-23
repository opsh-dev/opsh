import { describe, expect, it } from 'vitest';
import {
  GLYPHS,
  HINTS,
  OVERLAY,
  contextMenuWidth,
  fitHints,
  hintText,
  keyHint,
  overlayBodyRows,
  overlayContentWidth,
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
    expect(hintText([HINTS.move, HINTS.apply])).toBe('↑/↓ move · Enter apply');
  });

  it('drops the movement hint before truncating a narrow footer', () => {
    const hints = fitHints([HINTS.move, HINTS.select, HINTS.close], 24);
    expect(hintText(hints)).toBe('Enter select · Esc close');
  });

  it('keeps the primary action and Esc when a footer is very narrow', () => {
    const hints = fitHints(
      [HINTS.move, HINTS.toggle, HINTS.apply, HINTS.focusInput, HINTS.back],
      30,
    );
    expect(hints).toContain(HINTS.toggle);
    expect(hints).toContain(HINTS.back);
    expect(hintText(hints).length).toBeLessThanOrEqual(30);
  });

  it('keeps a combined n/Esc hint as the Esc hint', () => {
    const hints = fitHints(
      [HINTS.approve, HINTS.editPlan, HINTS.deny, HINTS.page],
      26,
    );
    expect(hints).toEqual([HINTS.approve, HINTS.deny]);
  });

  it('never drops protected hints, even when they overflow', () => {
    expect(fitHints([HINTS.move, HINTS.select, HINTS.page, HINTS.close], 4)).toEqual([
      HINTS.select,
      HINTS.close,
    ]);
  });

  it('derives overlay content and context-menu widths from shared tokens', () => {
    expect(overlayContentWidth(OVERLAY.menuWidth)).toBe(OVERLAY.menuWidth - 4);
    expect(overlayContentWidth(2)).toBe(1);
    expect(contextMenuWidth(120)).toBe(OVERLAY.contextWidth);
    expect(contextMenuWidth(20)).toBe(18);
    expect(contextMenuWidth(4)).toBe(OVERLAY.minWidth);
  });

  it('uses a distinct label for every hint meaning', () => {
    const seen = new Map<string, string>();
    for (const [name, hint] of Object.entries(HINTS)) {
      const key = `${hint.keys} ${hint.label}`;
      expect(seen.get(key), `${name} duplicates ${seen.get(key)}`).toBeUndefined();
      seen.set(key, name);
    }
  });

  it('budgets overlay rows from shared chrome', () => {
    expect(overlayBodyRows(20, { subtitle: true, hints: true })).toBe(15);
    expect(
      overlayBodyRows(20, { subtitle: true, hints: true, footer: true, extra: 1 }),
    ).toBe(13);
    // Never return a negative body on a tiny terminal.
    expect(overlayBodyRows(1, { subtitle: true, hints: true })).toBe(1);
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
