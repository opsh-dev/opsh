import type { Tone } from '../util/tone.js';
import type { UIState } from './state.js';
import type { TranscriptItem } from './transcript/types.js';

/** Shared state access every controller receives from the facade. */
export interface UiStateDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
}

export interface UiNoticeDeps {
  notice: (text: string, tone?: Tone) => void;
}

export interface UiErrorDeps {
  error: (text: string) => void;
}

/** State, notice, and transcript helpers used by runtime and session controllers. */
export interface UiTranscriptDeps extends UiStateDeps, UiNoticeDeps, UiErrorDeps {
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
}
