import type { ApprovalMode } from '../config/types.js';
import type { EffortSetting } from '../llm/effort.js';
import type { HostView } from '../core/types.js';
import type { Tone } from './format.js';
import type { GroupActionId, HostActionId } from './hostActions.js';
import { DEFAULT_THEME_ID } from './theme.js';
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

export type MenuKind =
  | 'palette'
  | 'theme'
  | 'model'
  | 'remove-model'
  | 'provider'
  | 'provider-disconnect'
  | 'provider-model'
  | 'effort'
  | 'policy'
  | 'target'
  | 'run'
  | 'hosts'
  | 'host-pick'
  | 'group-pick'
  | 'group-target'
  | 'host-actions'
  | 'groups'
  | 'group-actions'
  | 'sidebar-actions';

export interface MenuItem {
  id: string;
  label: string;
  /** Only for rows whose label is not enough on its own. */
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

export interface MenuInput {
  label: string;
  value: string;
  placeholder: string;
}

/** What a menu step was opened for, so it can be rebuilt when stepping back. */
export interface MenuArgs {
  /** Follow-up host/group action chosen from /hosts. */
  action?: HostActionId | GroupActionId;
  host?: string;
  group?: string;
  /** Catalog provider whose models are shown. */
  provider?: string;
  /** Selected tab in a tabbed menu. */
  tab?: string;
}

/** Every menu, picker, palette, and context menu. */
export interface MenuState {
  kind: MenuKind;
  title: string;
  /** Shown under the title. Never a description of the menu. */
  warning?: string;
  items: MenuItem[];
  index: number;
  multiple: boolean;
  /** Checked item ids for multi-select menus. */
  selected: string[];
  /** Optional free-form field, used by /run and /target expressions. */
  input?: MenuInput;
  inputFocused?: boolean;
  /** True when `input` filters rows instead of applying a command parameter. */
  search?: boolean;
  /** Input-only menus render the field without a list or empty-state row. */
  listHidden?: boolean;
  /** Unfiltered rows for search menus, so typing can rebuild `items`. */
  allItems?: MenuItem[];
  tabs?: Array<{ id: string; label: string }>;
  args?: MenuArgs;
  /** The step this menu was opened from; Esc returns to it. */
  parent?: MenuState;
  /** Screen position of a context menu. Menus without one are centered. */
  anchor?: { x: number; y: number };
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
  /** The open menu. Nested steps link to the menu they came from. */
  menu?: MenuState;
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
