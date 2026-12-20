import type { HostView } from '../../core/types.js';
import type { GroupActionId, HostActionId } from '../hosts/hostActions.js';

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
  | 'sessions'
  | 'tree'
  | 'label-turn'
  | 'turn-actions'
  | 'run'
  | 'runbook'
  | 'runbook-vars'
  | 'runbook-save'
  | 'tab-actions'
  | 'rename-session'
  | 'hosts'
  | 'host-pick'
  | 'group-pick'
  | 'group-target'
  | 'host-actions'
  | 'groups'
  | 'group-actions'
  | 'sidebar-actions'
  | 'mcp'
  | 'mcp-server'
  | 'packages';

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
  /** MCP server whose tools are shown. */
  mcpServer?: string;
  /** Selected tab in a tabbed menu. */
  tab?: string;
  /** Session turn targeted by a transcript context menu. */
  turnId?: string;
  /** Session tab targeted by a tab context menu. */
  sessionId?: string;
  sessionTitle?: string;
  /** Runbook whose variables are being entered. */
  runbookId?: string;
  /** Return to the parent menu after a successful rename instead of closing. */
  returnToParent?: boolean;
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
  /** Item id armed by a destructive shortcut; rendered with a danger background. */
  danger?: string;
  /** The step this menu was opened from; Esc returns to it. */
  parent?: MenuState;
  /** Screen position of a context menu. Menus without one are centered. */
  anchor?: { x: number; y: number };
}
