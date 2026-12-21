import { describe, expect, it } from 'vitest';
import {
  SESSION_TAB_HOVER_LABEL_WIDTH,
  SESSION_TAB_WIDTH,
  sessionTabHoverLabel,
  sessionTabHoverScrolls,
  sessionTabLabel,
  sessionTabWindow,
} from '../../../../src/ui/session/sessionTabs.js';

const tab = (index: number) => ({ id: `ses_${index}`, title: `Session ${index}` });

describe('session tabs', () => {
  it('fits a title into one fixed-width cell', () => {
    expect(sessionTabLabel('Check disk')).toBe(' Check disk');
    expect(sessionTabLabel('x'.repeat(100)).length).toBe(SESSION_TAB_WIDTH);
    expect(sessionTabLabel('  two\nlines  ')).toBe(' two lines');
    expect(sessionTabLabel('Check \u009bdisk')).toBe(' Check disk');
    expect(sessionTabLabel('')).toBe(' Untitled');
  });

  it('scrolls a long title through the hovered tab', () => {
    const title = 'Investigate the nginx worker pool';
    const first = sessionTabHoverLabel(title, SESSION_TAB_HOVER_LABEL_WIDTH, 0);
    const later = sessionTabHoverLabel(title, SESSION_TAB_HOVER_LABEL_WIDTH, 10);

    expect(Array.from(first)).toHaveLength(SESSION_TAB_HOVER_LABEL_WIDTH);
    expect(first.startsWith(' Investigate')).toBe(true);
    expect(later).not.toBe(first);
    expect(sessionTabHoverLabel('Fix nginx', SESSION_TAB_HOVER_LABEL_WIDTH, 0)).toBe(' Fix nginx');
  });

  it('scrolls by whole characters, including emoji', () => {
    const title = '😀'.repeat(30);
    const label = sessionTabHoverLabel(title, SESSION_TAB_HOVER_LABEL_WIDTH, 7);
    expect(Array.from(label)).toHaveLength(SESSION_TAB_HOVER_LABEL_WIDTH);
    expect(label.isWellFormed()).toBe(true);
  });

  it('keeps a fixed prefix while a hovered title scrolls', () => {
    const title = 'Investigate the nginx worker pool';
    const prefix = ' ⠋ ';
    const first = sessionTabHoverLabel(title, SESSION_TAB_HOVER_LABEL_WIDTH, 0, prefix);
    const later = sessionTabHoverLabel(title, SESSION_TAB_HOVER_LABEL_WIDTH, 10, prefix);
    expect(Array.from(first)).toHaveLength(SESSION_TAB_HOVER_LABEL_WIDTH);
    expect(first.startsWith(prefix)).toBe(true);
    expect(later.startsWith(prefix)).toBe(true);
    expect(later).not.toBe(first);
    expect(sessionTabHoverLabel('Fix nginx', SESSION_TAB_HOVER_LABEL_WIDTH, 0, prefix)).toBe(
      ' ⠋ Fix nginx',
    );
  });

  it('accounts for a fixed prefix when deciding whether to scroll', () => {
    expect(sessionTabHoverScrolls('Fix nginx')).toBe(false);
    expect(sessionTabHoverScrolls('Investigate the nginx worker pool')).toBe(true);
    expect(sessionTabHoverScrolls('Short title', SESSION_TAB_HOVER_LABEL_WIDTH, ' ⠋ ')).toBe(false);
    expect(sessionTabHoverScrolls('Restart nginx', SESSION_TAB_HOVER_LABEL_WIDTH, ' ⠋ ')).toBe(
      true,
    );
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
