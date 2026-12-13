import type { ApprovalMode } from '../../config/types.js';
import type { EffortSetting } from '../../llm/effort.js';
import type { Tone } from '../format.js';
import type { UIState } from '../state.js';
import type { AgentTurnState, TranscriptItem } from '../transcript/types.js';

/**
 * State that belongs to one session tab. Everything else in `UIState` is
 * application-wide and stays in the single global store.
 */
export interface TabViewState {
  transcript: TranscriptItem[];
  turns: Record<string, AgentTurnState>;
  activeTurnId?: string;
  taskRunning: boolean;
  cancelArmed: boolean;
  usage: UIState['usage'];
  contextTokens: number;
  contextWindow: number;
  targetExpression: string;
  targetHosts: string[];
  targetLabel: string;
  branchLabel?: string;
  approvalMode: ApprovalMode;
  showWelcome: boolean;
  scrollBack: number;
  modelId: string;
  modelLabel: string;
  effort: EffortSetting;
  btw?: UIState['btw'];
  report?: UIState['report'];
}

const TAB_KEYS = [
  'transcript',
  'turns',
  'activeTurnId',
  'taskRunning',
  'cancelArmed',
  'usage',
  'contextTokens',
  'contextWindow',
  'targetExpression',
  'targetHosts',
  'targetLabel',
  'branchLabel',
  'approvalMode',
  'showWelcome',
  'scrollBack',
  'modelId',
  'modelLabel',
  'effort',
  'btw',
  'report',
] as const satisfies readonly (keyof UIState & keyof TabViewState)[];

type TabKey = (typeof TAB_KEYS)[number];

function isTabKey(key: string): key is TabKey {
  return (TAB_KEYS as readonly string[]).includes(key);
}

export interface TabViewBridge {
  getGlobalState: () => UIState;
  updateGlobal: (patch: Partial<UIState>) => void;
  addGlobalTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  isActive: () => boolean;
  onTaskRunningChange?: (running: boolean) => void;
}

/**
 * The mutable state of one tab's runtime and transcript. Writes are mirrored
 * into the global store only while this tab is active; background tabs keep
 * their own copy and are copied back in when selected.
 */
export class TabViewStore {
  private state: TabViewState;

  constructor(
    readonly id: string,
    initial: TabViewState,
    private readonly bridge: TabViewBridge,
  ) {
    this.state = initial;
  }

  snapshot(): TabViewState {
    return this.state;
  }

  /** Full UI snapshot for AgentRuntime/TranscriptStream reads. */
  runtimeState(): UIState {
    const global = this.bridge.getGlobalState();
    // The active transcript is authoritative in the global store: slash
    // reports and notices can be appended there without touching this tab.
    if (this.bridge.isActive()) {
      return { ...global, ...this.state, transcript: global.transcript };
    }
    return { ...global, ...this.state };
  }

  /** Copy the tab fields out of the active global state before switching away. */
  captureFrom(state: UIState): void {
    const next = { ...this.state };
    for (const key of TAB_KEYS) {
      (next as Record<TabKey, unknown>)[key] = state[key];
    }
    this.state = next;
  }

  /** Copy tab fields supplied by a direct UI action into this tab. */
  capturePatch(patch: Partial<UIState>): void {
    const next = { ...this.state };
    let changed = false;
    for (const key of TAB_KEYS) {
      if (!(key in patch)) continue;
      (next as Record<TabKey, unknown>)[key] = patch[key];
      changed = true;
    }
    if (changed) this.state = next;
  }

  /** Apply a runtime/stream patch, mirroring it when this tab is visible. */
  update(patch: Partial<UIState>): void {
    const local: Partial<UIState> = {};
    const global: Partial<UIState> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (isTabKey(key)) (local as Record<string, unknown>)[key] = value;
      else (global as Record<string, unknown>)[key] = value;
    }
    if (Object.keys(local).length > 0) {
      const wasRunning = this.state.taskRunning;
      this.state = { ...this.state, ...(local as Partial<TabViewState>) };
      if (this.bridge.isActive()) this.bridge.updateGlobal(local);
      if (this.state.taskRunning !== wasRunning) {
        this.bridge.onTaskRunningChange?.(this.state.taskRunning);
      }
    }
    if (Object.keys(global).length > 0) this.bridge.updateGlobal(global);
  }

  addTranscript(item: TranscriptItem): void {
    this.state = { ...this.state, transcript: [...this.state.transcript, item] };
    if (this.bridge.isActive()) this.bridge.addGlobalTranscript(item);
  }

  nextTranscriptId(): string {
    return this.bridge.nextTranscriptId();
  }

  notice(text: string, tone: Tone = 'info'): void {
    this.addTranscript({
      id: this.nextTranscriptId(),
      kind: 'notice',
      text,
      at: Date.now(),
      tone,
    });
  }

  error(text: string): void {
    this.notice(text, 'error');
  }
}
