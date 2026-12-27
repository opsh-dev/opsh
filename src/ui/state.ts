import type { EffortSetting } from '../llm/effort.js';
import type { ApprovalMode } from '../config/types.js';
import type { HostView } from '../core/types.js';
import type { Tone } from './format.js';
import type { Interaction } from './interaction/types.js';
import type { MenuState } from './menu/types.js';
import type { ServerStatus } from './remote/types.js';
import { DEFAULT_THEME_ID } from './theme.js';
import type { AgentTurnState, TranscriptItem } from './transcript/types.js';

export interface SessionTabState {
  id: string;
  title: string;
  /** A task is running in this session, including while it is not active. */
  running?: boolean;
  /** A dialog is waiting for this session; its tab blinks while another is active. */
  attention?: boolean;
}

/** One-shot tab animation emitted when a blank scratch tab is replaced. */
export interface SessionTabReplacement {
  seq: number;
  kind: 'replace';
  /** `close` slides the old tab out before the new one; `new` shows the new one first. */
  action: 'close' | 'new';
  from: SessionTabState;
  to: SessionTabState;
}

/** One-shot slide-out for any tab being closed. */
export interface SessionTabClose {
  seq: number;
  kind: 'close';
  tab: SessionTabState;
  /** Position in the tab row before removal. */
  index: number;
  /** The closed tab was the active one. */
  active: boolean;
}

/** One-shot slide-in for a tab that just appeared. */
export interface SessionTabOpen {
  seq: number;
  kind: 'open';
  tab: SessionTabState;
  active: boolean;
}

export type SessionTabTransition = SessionTabReplacement | SessionTabClose | SessionTabOpen;

/** A read-only report shown in a floating text panel. */
export interface ReportState {
  title: string;
  subtitle?: string;
  body: string;
  /** First visible line in the dialog. */
  scroll?: number;
}

/** A side question answered outside the main conversation. */
export interface BtwState {
  question: string;
  answer: string;
  status: 'loading' | 'streaming' | 'done' | 'error';
  error?: string;
  /** First visible line in the answer dialog. */
  scroll?: number;
}

export type UpdateStatus = 'idle' | 'available' | 'installing' | 'installed';

/** Application-wide state for the version indicator and `/upgrade`. */
export interface UpdateState {
  status: UpdateStatus;
  current: string;
  latest?: string;
}

export type UpgradePhase =
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'installing'
  | 'installed'
  | 'error';

export type UpgradeProgressStage =
  | 'download'
  | 'verify'
  | 'unpack'
  | 'replace'
  | 'validate'
  | 'npm';

/** Download and install progress shown in the dialog while the upgrade runs. */
export interface UpgradeProgressState {
  stage: UpgradeProgressStage;
  received?: number;
  total?: number;
}

/** The single floating dialog that owns the `/upgrade` flow. */
export interface UpgradeDialogState {
  phase: UpgradePhase;
  current: string;
  latest?: string;
  message?: string;
  /** Release of a background daemon that still runs the old version. */
  daemonVersion?: string;
  /** Present while the install is running. */
  progress?: UpgradeProgressState;
  /** First visible line when an error or long status overflows. */
  scroll?: number;
}

export interface UIState {
  ready: boolean;
  startupError?: string;
  /** Task server status for the header; undefined until a server is connected. */
  serverStatus?: ServerStatus;
  hosts: HostView[];
  /** Persisted group order, including empty groups. */
  groups: string[];
  targetExpression: string;
  targetHosts: string[];
  targetLabel: string;
  /** Label of the active session-tree leaf, when it has one. */
  branchLabel?: string;
  focus: 'input' | 'sidebar';
  sidebarHidden: boolean;
  /** Session override for the sidebar width; clamped by the layout. */
  sidebarWidth?: number;
  sidebarIndex: number;
  input: string;
  modelId: string;
  modelLabel: string;
  /** Active durable session id, when one exists. */
  sessionId?: string;
  /** Every saved session plus the current one, in tab order. */
  sessionTabs: SessionTabState[];
  /** Transient slide animation for a replaced blank tab. */
  sessionTabTransition?: SessionTabTransition;
  effort: EffortSetting;
  /** Launch welcome panel; hidden by the first task or /clear. */
  showWelcome: boolean;
  transcript: TranscriptItem[];
  /** Collapsible execution state and live counters, keyed by agent turn id. */
  turns: Record<string, AgentTurnState>;
  /** Most recent agent turn; Ctrl+O and summary-line clicks target it. */
  activeTurnId?: string;
  interaction?: Interaction;
  /** The open menu. Nested steps link to the menu they came from. */
  menu?: MenuState;
  /** A `/btw` side question and its answer. */
  btw?: BtwState;
  /** A `/context` or `/audit` report dialog. */
  report?: ReportState;
  /** Directory where opsh was launched; the only local workspace. */
  workspaceRoot?: string;
  /** Incremented when slash-command templates are loaded or reloaded. */
  commandsRevision: number;
  /** Confirmed color theme. Preview selections do not change it until applied. */
  themeId: string;
  /** Theme under the cursor in the /themes menu; applied live but not persisted. */
  themePreview?: string;
  taskRunning: boolean;
  /** First Esc on a running task arms cancellation; the second cancels. */
  cancelArmed: boolean;
  approvalMode: ApprovalMode;
  approvalLocked: boolean;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  /** Tokens in the latest prompt context for this session. */
  contextTokens: number;
  /** Model context window used to compute the percentage; 0 when unknown. */
  contextWindow: number;
  lastAuditPath: string;
  exitRequested: boolean;
  /** Lines scrolled up from the bottom of the transcript. 0 follows new output. */
  scrollBack: number;
  /** Latest release check and in-flight upgrade state. */
  update?: UpdateState;
  /** Floating `/upgrade` dialog; global so it survives tab switches. */
  upgradeDialog?: UpgradeDialogState;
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
    sessionTabs: [],
    effort: 'default',
    showWelcome: true,
    transcript: [],
    turns: {},
    themeId: DEFAULT_THEME_ID,
    commandsRevision: 0,
    taskRunning: false,
    cancelArmed: false,
    approvalMode: 'build',
    approvalLocked: false,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    contextTokens: 0,
    contextWindow: 0,
    lastAuditPath: '',
    exitRequested: false,
    scrollBack: 0,
  };
}
