import type { HostView } from '../core/types.js';
import type { ArgumentChoices } from './slash.js';

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

/** Build the argument completion table from the current hosts and configured models. */
export function completionChoices(
  hosts: readonly HostView[],
  modelIds: readonly string[],
): ArgumentChoices {
  const hostChoices = hosts.map((view) => ({
    value: view.host.name,
    description: view.status,
  }));
  const tags = unique(hosts.flatMap((view) => view.host.tags));
  const groups = unique(
    hosts.flatMap((view) => (view.host.group ? [view.host.group] : [])),
  );
  const hostWithAll = [
    { value: 'all', description: 'all hosts' },
    ...hostChoices.filter((choice) => choice.value !== 'all'),
  ];

  return {
    '/policy': {
      values: [
        { value: 'read-only', description: 'plan only; no writes or changes' },
        { value: 'strict', description: 'ask before every command' },
        { value: 'balanced', description: 'default; ask for changes' },
        { value: 'trusted', description: 'auto-approve; destructive asks' },
        { value: 'yolo', description: 'no approval prompts' },
      ],
    },
    '/model': {
      values: modelIds.map((id) => ({ value: id, description: 'model' })),
    },
    '/effort': {
      values: [
        { value: 'default', description: 'provider default' },
        { value: 'low', description: 'less reasoning' },
        { value: 'medium', description: 'balanced reasoning' },
        { value: 'high', description: 'more reasoning' },
      ],
    },
    '/connect': { values: hostWithAll, multiple: true, exclusiveValues: ['all'] },
    '/disconnect': { values: hostWithAll, multiple: true, exclusiveValues: ['all'] },
    '/reconnect': { values: hostChoices },
    '/target': {
      values: [
        { value: 'all', description: 'all hosts' },
        ...hostChoices,
        ...tags.map((tag) => ({ value: `tag:${tag}`, description: 'tag' })),
        ...groups.map((group) => ({ value: `group:${group}`, description: 'group' })),
      ],
      multiple: true,
      exclusiveValues: ['all'],
    },
  };
}
