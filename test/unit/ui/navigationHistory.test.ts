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
  });
  return {
    nav,
    appendHistory,
    runPrompt,
    state: () => state,
    setInput(input: string) {
      state = { ...state, input };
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

  it('recalls shared history with the arrow action', () => {
    const harness = setup();
    harness.nav.submitInput();
    harness.setInput('');
    harness.nav.history(-1);
    expect(harness.state().input).toBe('hello');
  });
});
