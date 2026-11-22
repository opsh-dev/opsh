import type { ApprovalMode } from '../config/types.js';
import type { EffortSetting } from '../llm/effort.js';
import type { HostView } from '../core/types.js';
import type { Tone } from './format.js';
import type { PaletteView } from './help.js';
import { DEFAULT_THEME_ID, type ThemeId } from './theme.js';
import type { Interaction, TranscriptItem } from './types.js';

export interface AgentTurnRetryState {
  attempt: number;
  maxAttempts: number;
  retryAt: number;
  message: string;
}

/** Live, per-turn state for the collapsible reasoning and tool trace. */
export interface AgentTurnState {
  id: string;
  /** True when the execution block (thinking + tool trace) is expanded. */
  expanded: boolean;
  startedAt: number;
  finishedAt?: number;
  thoughts: number;
  commands: number;
  edits: number;
  reads: number;
  retry?: AgentTurnRetryState;
}

export type CommandMenuKind =
  | 'model'
  | 'remove-model'
  | 'provider'
  | 'provider-disconnect'
  | 'provider-model'
  | 'effort'
  | 'policy'
  | 'target'
  | 'connect'
  | 'disconnect'
  | 'reconnect'
  | 'run'
  | 'hosts'
  | 'host-pick'
  | 'group-pick'
  | 'group-target';

export type HostsMenuAction =
  | 'add'
  | 'edit-host'
  | 'delete-host'
  | 'connect'
  | 'disconnect'
  | 'reconnect'
  | 'create-group'
  | 'rename-group'
  | 'delete-group'
  | 'move-host'
  | 'move-group-up'
  | 'move-group-down';

export interface CommandMenuItem {
  id: string;
  label: string;
  description?: string;
  /** Host status shown as a colored glyph in host pickers. */
  status?: HostView['status'];
  /** Catalog provider that owns a model row in /models. */
  providerId?: string;
  /** Current value for single-select menus. */
  selected?: boolean;
  /** Optional heading used by grouped menus such as /hosts and /models. */
  section?: string;
}

export interface CommandMenuInput {
  label: string;
  value: string;
  placeholder: string;
}

/** A command parameter picker. Commands never take inline arguments. */
export interface CommandMenuState {
  kind: CommandMenuKind;
  title: string;
  hint: string;
  items: CommandMenuItem[];
  index: number;
  multiple: boolean;
  /** Checked item ids for multi-select menus. */
  selected: string[];
  /** Optional free-form field, used by /run and /target expressions. */
  input?: CommandMenuInput;
  inputFocused?: boolean;
  /** True when `input` filters rows instead of applying a command parameter. */
  search?: boolean;
  /** Input-only menus render the field without a list or empty-state row. */
  listHidden?: boolean;
  /** Unfiltered rows for search menus, so typing can rebuild `items`. */
  allItems?: CommandMenuItem[];
  /** Follow-up host/group action chosen from /hosts. */
  action?: HostsMenuAction;
  /** Host waiting for a target group in the move-to-group picker. */
  host?: string;
  /** Catalog provider whose models are shown by the provider-model picker. */
  provider?: string;
}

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
  /** Launch welcome panel; dismissed only by /clear or /reset. */
  showWelcome: boolean;
  transcript: TranscriptItem[];
  /** Collapsible execution state and live counters, keyed by agent turn id. */
  turns: Record<string, AgentTurnState>;
  /** Most recent agent turn; Ctrl+O and summary-line clicks target it. */
  activeTurnId?: string;
  interaction?: Interaction;
  palette: boolean;
  paletteView: PaletteView;
  paletteIndex: number;
  /** Command picker opened by a slash command. */
  commandMenu?: CommandMenuState;
  /** Confirmed color theme. Preview selections do not change it until applied. */
  themeId: ThemeId;
  /** Theme under the cursor in the /themes menu; applied live but not persisted. */
  themePreview?: ThemeId;
  themeMenu?: { index: number };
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
    showWelcome: true,
    transcript: [],
    turns: {},
    palette: false,
    paletteView: 'commands',
    paletteIndex: 0,
    themeId: DEFAULT_THEME_ID,
    taskRunning: false,
    cancelArmed: false,
    approvalMode: 'build',
    approvalLocked: false,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    lastAuditPath: '',
    exitRequested: false,
    scrollBack: 0,
  };
}
