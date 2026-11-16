import type { ApprovalProfile } from '../config/types.js';
import type { EffortSetting } from '../llm/effort.js';
import type { HostView } from '../core/types.js';
import type { Tone } from './format.js';
import type { PaletteView } from './help.js';
import type { RenderLine } from './renderLine.js';
import type { SelectionRange, TextSelectionRange } from './selection.js';
import type { Interaction, TranscriptItem } from './types.js';

export interface UIState {
  ready: boolean;
  startupError?: string;
  hosts: HostView[];
  targetExpression: string;
  targetHosts: string[];
  targetLabel: string;
  focus: 'input' | 'sidebar';
  sidebarHidden: boolean;
  sidebarIndex: number;
  input: string;
  /** Cursor position in `input`, measured in Unicode code points. */
  inputCursor: number;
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
  /** Maximum line offset reported by the transcript after layout. */
  maxScrollBack: number;
  /** Active mouse text selection in the transcript. */
  selection?: SelectionRange;
  /** Active mouse text selection in the prompt, in code points. */
  inputSelection?: TextSelectionRange;
  /** Transient top-right notification. */
  toast?: ToastState;
}

export interface ToastState {
  id: number;
  text: string;
  tone: Tone;
  at: number;
}

export interface TranscriptView {
  lines: RenderLine[];
  /** 0-based terminal column where the transcript pane starts. */
  left: number;
  /** 0-based terminal row where the transcript pane starts. */
  top: number;
  width: number;
  height: number;
  /** First transcript row currently visible. */
  topLine: number;
}

export interface InputView {
  /** 0-based terminal column where the prompt pane starts. */
  left: number;
  /** 0-based terminal row where the first visible prompt text row starts. */
  top: number;
  /** Prompt text width in code points. */
  width: number;
  /** Number of visible prompt text rows. */
  lines: number;
  /** First visual prompt line in the wrapped input. */
  startLine: number;
}

export function initialUIState(): UIState {
  return {
    ready: false,
    hosts: [],
    targetExpression: 'all',
    targetHosts: [],
    targetLabel: '[target: 0/0 hosts]',
    focus: 'input',
    sidebarHidden: false,
    sidebarIndex: 0,
    input: '',
    inputCursor: 0,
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
    maxScrollBack: 0,
  };
}
