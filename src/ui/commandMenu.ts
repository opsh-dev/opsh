import type { HostView } from '../core/types.js';
import { EFFORT_SETTINGS, type EffortSetting } from '../llm/effort.js';
import { APPROVAL_MODES, type ApprovalMode } from '../safety/modes.js';
import { formatStatus } from './format.js';
import type { CommandMenuItem, CommandMenuState } from './state.js';

export interface ModelChoice {
  id: string;
  label: string;
  description: string;
}

const EFFORT_HELP: Record<EffortSetting, string> = {
  default: 'provider default; send no effort field',
  low: 'faster, less reasoning',
  medium: 'balanced reasoning',
  high: 'more reasoning, slower',
};

/** `undefined` means the expression cannot be represented as a term list. */
function simpleTargetTerms(expression: string): string[] | undefined {
  const trimmed = expression.trim();
  if (!trimmed) return [];
  if (/[()"']|\b(?:AND|OR|NOT)\b/i.test(trimmed)) return undefined;
  return trimmed
    .split(',')
    .map((term) => term.trim())
    .filter(Boolean);
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

export function buildModelMenu(
  models: readonly ModelChoice[],
  currentId: string | undefined,
): CommandMenuState {
  const items = models.map((model) => ({
    id: model.id,
    label: model.label,
    description: model.description,
    selected: model.id === currentId,
  }));
  return {
    kind: 'model',
    title: 'Model',
    hint: 'Enter switches the active model · Esc cancels',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildEffortMenu(current: EffortSetting): CommandMenuState {
  const items = EFFORT_SETTINGS.map((level) => ({
    id: level,
    label: level,
    description: EFFORT_HELP[level],
    selected: level === current,
  }));
  return {
    kind: 'effort',
    title: `Reasoning effort · ${current}`,
    hint: 'Saved per model · Enter applies · Esc cancels',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildPolicyMenu(current: ApprovalMode, locked: boolean): CommandMenuState {
  const items = (Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => ({
    id: mode,
    label: mode,
    description: APPROVAL_MODES[mode].description,
    selected: mode === current,
  }));
  return {
    kind: 'policy',
    title: `Approval policy · ${current}${locked ? ' (locked)' : ''}`,
    hint: locked
      ? 'Read-only lock is active. Edit approval.profile and restart to change it.'
      : 'Enter applies · Esc cancels',
    items,
    index: Math.max(0, items.findIndex((item) => item.selected)),
    multiple: false,
    selected: [],
  };
}

export function buildTargetMenu(
  expression: string,
  targetHosts: readonly string[],
  hosts: readonly HostView[],
): CommandMenuState {
  const tags = unique(hosts.flatMap((view) => view.host.tags));
  const groups = unique(
    hosts.flatMap((view) => (view.host.group ? [view.host.group] : [])),
  );
  const items: CommandMenuItem[] = [
    { id: 'all', label: 'all', description: 'every configured host' },
    ...hosts.map((view) => ({
      id: view.host.name,
      label: view.host.name,
      description: formatStatus(view.status),
    })),
    ...tags.map((tag) => ({
      id: `tag:${tag}`,
      label: `tag:${tag}`,
      description: 'tag',
    })),
    ...groups.map((group) => ({
      id: `group:${group}`,
      label: `group:${group}`,
      description: 'group',
    })),
  ];
  const ids = new Set(items.map((item) => item.id));
  // The sidebar writes `manual` when hosts are toggled directly. It is not an
  // expression, so start from the resolved host list instead of trying to
  // resolve the literal word.
  const manual = expression === 'manual';
  const terms = manual ? [] : simpleTargetTerms(expression);
  const representable = terms?.every((term) => ids.has(term)) ? terms : undefined;
  const selected =
    expression === 'all'
      ? ['all']
      : manual
        ? targetHosts.filter((name) => ids.has(name))
        : representable ?? targetHosts.filter((name) => ids.has(name));
  const complex = !manual && representable === undefined;
  const selectedSet = new Set(selected);
  const resolvedItems = items.map((item) => ({
    ...item,
    selected: selectedSet.has(item.id),
  }));
  return {
    kind: 'target',
    title: 'Target set',
    hint: 'Space toggles · Enter applies · Tab edits an expression · Esc cancels',
    items: resolvedItems,
    index: Math.max(0, resolvedItems.findIndex((item) => item.selected)),
    multiple: true,
    selected,
    input: {
      label: 'expression',
      value: complex ? expression : '',
      placeholder: 'optional: tag:web AND NOT tag:staging',
    },
    inputFocused: complex,
  };
}

export function buildConnectionMenu(
  kind: 'connect' | 'disconnect' | 'reconnect',
  hosts: readonly HostView[],
): CommandMenuState {
  if (kind === 'reconnect') {
    const items = hosts.map((view) => ({
      id: view.host.name,
      label: view.host.name,
      description: formatStatus(view.status),
    }));
    return {
      kind,
      title: 'Reconnect host',
      hint: 'Enter reconnects the selected host · Esc cancels',
      items,
      index: 0,
      multiple: false,
      selected: [],
    };
  }
  const items = [
    { id: 'all', label: 'all', description: 'every configured host' },
    ...hosts.map((view) => ({
      id: view.host.name,
      label: view.host.name,
      description: formatStatus(view.status),
    })),
  ];
  return {
    kind,
    title: kind === 'connect' ? 'Connect hosts' : 'Disconnect hosts',
    hint: `Space toggles · Enter ${kind}s · Esc cancels`,
    items,
    index: 0,
    multiple: true,
    selected: [],
  };
}

export function buildRunMenu(): CommandMenuState {
  return {
    kind: 'run',
    title: 'Run command',
    hint: 'Enter runs · Esc cancels · supports --sudo and --timeout',
    items: [],
    index: 0,
    multiple: false,
    selected: [],
    input: {
      label: 'command',
      value: '',
      placeholder: 'df -P -h',
    },
    inputFocused: true,
  };
}
