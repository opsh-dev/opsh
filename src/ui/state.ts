import type { ApprovalProfile } from '../config/types.js';
import type { EffortSetting } from '../llm/effort.js';
import type { HostView } from '../core/types.js';
import type { Tone } from './format.js';
import type { PaletteView } from './help.js';
import type { Interaction, TranscriptItem } from './types.js';

export interface UIState {
  ready: boolean;
  startupError?: string;
  hosts: HostView[];
  /** Persisted group order, including empty groups. */
  groups: string[];
  targetExpression: string;
  targetHosts: string[];
  targetLabel: string;
  focus: 'input' | 'sidebar';
  sidebarHidden: boolean;
  /** Session override for the sidebar width; clamped by the layout. */
  sidebarWidth?: number;
  sidebarIndex: number;
  input: string;
  modelId: string;
  modelLabel: string;
  effort: EffortSetting;
  transcript: TranscriptItem[];
  interaction?: Interaction;
  palette: boolean;
  paletteView: PaletteView;
  paletteIndex: number;
  taskRunning: boolean;
  approvalMode: ApprovalProfile;
  approvalLocked: boolean;
  /** Show model reasoning blocks in the transcript. */
  showThinking: boolean;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  lastAuditPath: string;
  exitRequested: boolean;
  /** Lines scrolled up from the bottom of the transcript. 0 follows new output. */
  scrollBack: number;
  /** Transient top-right notification. */
  toast?: ToastState;
}

export interface ToastState {
  id: number;
  text: string;
  tone: Tone;
  at: number;
}

export function initialUIState(): UIState {
  return {
    ready: false,
    hosts: [],
    groups: [],
    targetExpression: 'all',
    targetHosts: [],
    targetLabel: '[target: 0/0 hosts]',
    focus: 'input',
    sidebarHidden: false,
    sidebarIndex: 0,
    input: '',
    modelId: '',
    modelLabel: '(no model configured)',
    effort: 'default',
    transcript: [],
    palette: false,
    paletteView: 'commands',
    paletteIndex: 0,
    taskRunning: false,
    approvalMode: 'balanced',
    approvalLocked: false,
    showThinking: false,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    lastAuditPath: '',
    exitRequested: false,
    scrollBack: 0,
  };
}
