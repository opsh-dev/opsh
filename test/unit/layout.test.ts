import { describe, expect, it } from 'vitest';
import { computeLayout } from '../../src/ui/layout.js';

describe('TUI layout', () => {
  it('leaves the final terminal column unused', () => {
    expect(computeLayout(100, 40).appWidth).toBe(99);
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
    expect(layout.bodyHeight).toBe(30 - layout.headerHeight - 5);
  });
});
