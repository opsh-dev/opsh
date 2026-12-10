import { describe, expect, it, vi } from 'vitest';
import { NavigationController } from '../../../src/ui/navigationController.js';
import { initialUIState, type UIState } from '../../../src/ui/state.js';

function setup() {
  let state: UIState = { ...initialUIState(), input: 'hello' };
  const history: string[] = [];
  const appendHistory = vi.fn((text: string) => {
    if (history.at(-1) !== text) history.push(text);
  });
  const runPrompt = vi.fn();
  const nav = new NavigationController({
    getState: () => state,
    update: (patch) => {
      state = { ...state, ...patch };
    },
    notice: vi.fn(),
    runPrompt,
    hostCount: () => 0,
    persistSidebarWidth: vi.fn(),
    persistSidebarHidden: vi.fn(),
    history: () => history,
    appendHistory,
    recallHistory: (input) => {
      state = { ...state, input };
    },
  });
  return {
    nav,
    appendHistory,
    runPrompt,
    state: () => state,
    setInput(input: string) {
      nav.setInput(input);
    },
  };
}

describe('prompt history navigation', () => {
  it('records a submitted prompt and clears the input', () => {
    const harness = setup();
    harness.nav.submitInput();
    expect(harness.appendHistory).toHaveBeenCalledWith('hello');
    expect(harness.runPrompt).toHaveBeenCalledWith('hello');
    expect(harness.state().input).toBe('');
  });

  it('does not record slash commands', () => {
    const harness = setup();
    harness.setInput('/status');
    harness.nav.submitInput();
    expect(harness.appendHistory).not.toHaveBeenCalled();
    expect(harness.runPrompt).toHaveBeenCalledWith('/status');
  });

  it('recalls shared history with the arrow action', () => {
    const harness = setup();
    harness.nav.submitInput();
    harness.setInput('');
    harness.nav.history(-1);
    expect(harness.state().input).toBe('hello');
  });

  it('navigates older entries and restores the draft', () => {
    const harness = setup();
    harness.nav.submitInput();
    harness.setInput('second');
    harness.nav.submitInput();
    harness.setInput('draft');
    harness.nav.history(-1);
    expect(harness.state().input).toBe('second');
    harness.nav.history(-1);
    expect(harness.state().input).toBe('hello');
    harness.nav.history(1);
    expect(harness.state().input).toBe('second');
    harness.nav.history(1);
    expect(harness.state().input).toBe('draft');
  });

  it('restarts from the newest entry after editing a recalled prompt', () => {
    const harness = setup();
    harness.nav.submitInput();
    harness.setInput('second');
    harness.nav.submitInput();
    harness.setInput('third');
    harness.nav.submitInput();
    harness.setInput('draft');

    harness.nav.history(-1);
    harness.nav.history(-1);
    expect(harness.state().input).toBe('second');
    harness.setInput('second edited');
    harness.nav.history(-1);
    expect(harness.state().input).toBe('third');
  });
});
