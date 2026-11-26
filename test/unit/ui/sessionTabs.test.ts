import { describe, expect, it } from 'vitest';
import {
  SESSION_TAB_WIDTH,
  sessionTabLabel,
  sessionTabWindow,
} from '../../../src/ui/sessionTabs.js';

const tab = (index: number) => ({ id: `ses_${index}`, title: `Session ${index}` });

describe('session tabs', () => {
  it('fits a title into one fixed-width cell', () => {
    expect(sessionTabLabel('Check disk')).toBe(' Check disk');
    expect(sessionTabLabel('x'.repeat(100)).length).toBe(SESSION_TAB_WIDTH);
    expect(sessionTabLabel('  two\nlines  ')).toBe(' two lines');
    expect(sessionTabLabel('')).toBe(' Untitled');
  });

  it('windows tabs without losing the requested start', () => {
    const tabs = Array.from({ length: 20 }, (_, index) => tab(index));
    const window = sessionTabWindow(tabs, 6, SESSION_TAB_WIDTH * 4);
    expect(window.start).toBe(6);
    expect(window.visible.map((entry) => entry.id)).toEqual([
      'ses_6',
      'ses_7',
      'ses_8',
      'ses_9',
    ]);
    expect(window.hiddenLeft).toBe(6);
    expect(window.hiddenRight).toBe(10);
  });

  it('clamps the window at the ends', () => {
    const tabs = Array.from({ length: 3 }, (_, index) => tab(index));
    expect(sessionTabWindow(tabs, 10, 1_000).start).toBe(0);
    expect(sessionTabWindow(tabs, -5, 1_000).start).toBe(0);
    expect(sessionTabWindow(tabs, 0, 1).visible).toHaveLength(1);
  });
});
