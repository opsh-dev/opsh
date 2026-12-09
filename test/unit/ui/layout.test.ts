import { describe, expect, it } from 'vitest';
import { computeLayout } from '../../../src/ui/layout.js';

describe('TUI layout', () => {
  it('uses the full terminal width with component-level inner padding', () => {
    expect(computeLayout(100, 40).appWidth).toBe(100);
  });

  it('hides the sidebar when space is tight', () => {
    expect(computeLayout(55, 30).sidebarWidth).toBe(0);
    expect(computeLayout(120, 30).sidebarWidth).toBeGreaterThan(0);
  });

  it('hides the sidebar when explicitly asked', () => {
    expect(computeLayout(120, 30, true).sidebarWidth).toBe(0);
  });

  it('keeps the transcript at least 12 columns wide', () => {
    expect(computeLayout(10, 20).transcriptWidth).toBe(12);
  });

  it('reserves the full input bar height, including the spacer row', () => {
    const layout = computeLayout(100, 30);
    expect(layout.bodyHeight).toBe(layout.contentHeight - 5);
  });

  it('reserves a permanent row for the info bar below the body', () => {
    const layout = computeLayout(100, 30);
    expect(layout.infoBarHeight).toBe(1);
    expect(layout.contentHeight).toBe(30 - layout.headerHeight - layout.infoBarHeight);
    expect(layout.bodyHeight).toBe(layout.contentHeight - 5);
  });

  it('reports the session tab row inside the transcript pane', () => {
    const base = computeLayout(100, 12);
    const tabs = computeLayout(100, 12, false, undefined, 2);
    expect(tabs.tabBarHeight).toBe(2);
    expect(tabs.headerHeight).toBe(base.headerHeight + 2);
    expect(tabs.contentHeight).toBe(base.contentHeight - 2);
    expect(tabs.bodyHeight).toBe(base.bodyHeight - 2);
    expect(tabs.maxInputLines).toBe(base.maxInputLines - 2);
  });

  it('uses a requested sidebar width and clamps it', () => {
    expect(computeLayout(100, 30, false, 30).sidebarWidth).toBe(30);
    expect(computeLayout(100, 30, false, 5).sidebarWidth).toBe(18);
    expect(computeLayout(100, 30, false, 80).sidebarWidth).toBe(50);
    expect(computeLayout(200, 30, false, 80).sidebarWidth).toBe(64);
  });

  it('keeps an override hidden while the sidebar is hidden', () => {
    expect(computeLayout(100, 30, true, 30).sidebarWidth).toBe(0);
  });
});
