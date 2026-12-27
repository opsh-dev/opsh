import { describe, expect, it } from 'vitest';
import { computeLayout } from '../../../src/ui/layout.js';
import { storyState, TUI_STORIES, type TuiStory } from '../../../src/ui/stories.js';
import { approvalDialogLayout } from '../../../src/ui/interaction/approvalView.js';
import { buildTranscriptRows } from '../../../src/ui/transcript/transcriptRows.js';
import { buildTranscriptTurns } from '../../../src/ui/transcript/transcriptModel.js';
import { sessionTabWindow } from '../../../src/ui/session/sessionTabs.js';
import { nativeTuiAvailable, renderTuiStory } from '../../support/tuiHarness.js';

const surfaceSnippets: Record<NonNullable<TuiStory['surface']>, string> = {
  header: 'daemon lost',
  report: 'Session context',
  btw: 'Why is disk usage high?',
  upgrade: 'New version',
  tabs: 'Disk check',
  toast: 'Copied to clipboard',
};

/** Stories whose text differs from the usual one of their surface. */
const storySnippets: Record<string, string> = {
  'upgrade-daemon': 'opsh daemon restart --wait',
};

describe('TUI story fixtures', () => {
  it('defines unique, complete stories', () => {
    expect(new Set(TUI_STORIES.map((story) => story.id)).size).toBe(TUI_STORIES.length);
    for (const story of TUI_STORIES) {
      expect(story.title.trim()).not.toBe('');
      expect(story.description.trim()).not.toBe('');
      const state = storyState(story);
      expect(state.ready).toBe(true);
      expect(state.themeId).toBeTruthy();
      expect(story.surface === undefined || story.surface in surfaceSnippets).toBe(true);
    }
  });

  it('keeps the main frame usable at 80x24 and wide sizes', () => {
    for (const story of TUI_STORIES) {
      const state = storyState(story);
      const tabRows = state.sessionTabs.length > 0 ? 1 : 0;
      for (const [columns, rows] of [
        [80, 24],
        [140, 40],
      ] as const) {
        const layout = computeLayout(columns, rows, state.sidebarHidden, state.sidebarWidth, tabRows);
        expect(layout.transcriptWidth, `${story.id} transcript`).toBeGreaterThanOrEqual(12);
        expect(layout.bodyHeight, `${story.id} body`).toBeGreaterThanOrEqual(10);
        expect(layout.promptWidth, `${story.id} prompt`).toBeGreaterThan(0);
        expect(layout.appWidth).toBe(columns);
      }
    }
  });

  it('drives production view-models from the same fixtures', () => {
    const transcript = TUI_STORIES.find((story) => story.id === 'transcript')!;
    const state = storyState(transcript);
    const turns = buildTranscriptTurns(state.transcript, state.turns);
    const rows = buildTranscriptRows(turns, { welcome: false });
    expect(rows.some((row) => row.kind === 'prompt')).toBe(true);
    expect(rows.some((row) => row.kind === 'step')).toBe(true);
    expect(rows.some((row) => row.kind === 'final')).toBe(true);

    const approval = TUI_STORIES.find((story) => story.id === 'approval')!;
    const interaction = storyState(approval).interaction;
    expect(interaction?.type).toBe('approval');
    if (interaction?.type === 'approval') {
      const layout = approvalDialogLayout(80, 24, interaction.request.detail);
      expect(layout.viewport.rows).toBeGreaterThan(0);
      expect(layout.maxScroll).toBeGreaterThanOrEqual(0);
    }

    const tabs = TUI_STORIES.find((story) => story.id === 'session-tabs')!;
    const tabState = storyState(tabs);
    const window = sessionTabWindow(tabState.sessionTabs, 0, 20);
    expect(window.visible.length).toBeGreaterThan(0);
    expect(window.visible.some((tab) => tab.id === tabState.sessionId)).toBe(true);
  });

  const nativeIt = nativeTuiAvailable() ? it : it.skip;
  nativeIt('renders surface stories through the production components', async () => {
    for (const story of TUI_STORIES) {
      if (!story.surface) continue;
      const setup = await renderTuiStory(story);
      try {
        const frame = setup.captureCharFrame();
        expect(frame.trim().length, story.id).toBeGreaterThan(0);
        expect(frame, story.id).toContain(storySnippets[story.id] ?? surfaceSnippets[story.surface]);
        // A session waiting for an answer shows a still marker, not a spinner.
        if (story.surface === 'tabs') expect(frame).toContain('● Rotate logs');
      } finally {
        await setup.dispose();
      }
    }
  });
});
