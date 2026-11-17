import { describe, expect, it } from 'vitest';
import {
  slashQuery,
  slashSuggestions,
  suggestionWindow,
  type ArgumentChoices,
  type SlashCommand,
} from '../../src/ui/slash.js';

const commands: SlashCommand[] = [
  { command: '/target', description: 'Set target', needsArg: true },
  { command: '/run', description: 'Run directly', needsArg: true },
  { command: '/model', description: 'List or switch models' },
  { command: '/reconnect', description: 'Reconnect a host', needsArg: true },
  { command: '/help', description: 'Show help' },
];

const argumentsByCommand: ArgumentChoices = {
  '/policy': {
    values: [
      { value: 'strict', description: 'ask before every command' },
      { value: 'balanced', description: 'default' },
      { value: 'trusted', description: 'auto-approve; destructive asks' },
    ],
  },
  '/model': {
    values: [
      { value: 'local', description: 'model' },
      { value: 'cloud', description: 'model' },
    ],
  },
  '/target': {
    values: [
      { value: 'all', description: 'all hosts' },
      { value: 'node1', description: 'host' },
      { value: 'node2', description: 'host' },
      { value: 'node3', description: 'host' },
      { value: 'tag:web', description: 'tag' },
    ],
    multiple: true,
    exclusiveValues: ['all'],
  },
};

describe('slash command suggestions', () => {
  it('recognizes a command word but not arguments', () => {
    expect(slashQuery('/')).toBe('/');
    expect(slashQuery('/TAR')).toBe('/tar');
    expect(slashQuery('/target ')).toBeUndefined();
    expect(slashQuery('/target web')).toBeUndefined();
    expect(slashQuery('hello')).toBeUndefined();
  });

  it('filters by prefix case-insensitively', () => {
    expect(slashSuggestions(commands, '/re').map((entry) => entry.label)).toEqual(['/reconnect']);
    expect(slashSuggestions(commands, '/TAR').map((entry) => entry.label)).toEqual(['/target']);
    expect(slashSuggestions(commands, '/zzz')).toEqual([]);
  });

  it('shows all commands for a bare slash', () => {
    expect(slashSuggestions(commands, '/').length).toBe(5);
  });

  it('lists commands alphabetically', () => {
    expect(slashSuggestions(commands, '/').map((entry) => entry.label)).toEqual([
      '/help',
      '/model',
      '/reconnect',
      '/run',
      '/target',
    ]);
  });

  it('hides the menu once the command is complete', () => {
    expect(slashSuggestions(commands, '/target')).toEqual([]);
    expect(slashSuggestions(commands, '/model')).toEqual([]);
    expect(slashSuggestions(commands, '/help')).toEqual([]);
  });

  it('adds a trailing space when completing a partial command', () => {
    expect(slashSuggestions(commands, '/targ')[0]?.insert).toBe('/target ');
    expect(slashSuggestions(commands, '/mode')[0]?.insert).toBe('/model');
  });

  it('hides argument suggestions when no choices are configured', () => {
    expect(slashSuggestions(commands, '/target ')).toEqual([]);
    expect(slashSuggestions(commands, '/target web-01')).toEqual([]);
  });
});

describe('slash argument suggestions', () => {
  it('shows the values after a command and a space', () => {
    expect(
      slashSuggestions([], '/policy ', argumentsByCommand).map((entry) => entry.label),
    ).toEqual(['strict', 'balanced', 'trusted']);
  });

  it('filters values by the current prefix', () => {
    expect(
      slashSuggestions([], '/policy st', argumentsByCommand).map((entry) => entry.label),
    ).toEqual(['strict']);
    expect(
      slashSuggestions([], '/model cl', argumentsByCommand).map((entry) => entry.label),
    ).toEqual(['cloud']);
  });

  it('inserts the full command plus the chosen value', () => {
    expect(slashSuggestions([], '/policy st', argumentsByCommand)[0]?.insert).toBe('/policy strict');
    expect(slashSuggestions([], '/policy ', argumentsByCommand)[0]?.insert).toBe('/policy strict');
  });

  it('adds a trailing space when completing a command with argument choices', () => {
    const cmds: SlashCommand[] = [
      { command: '/policy', description: 'Switch policy' },
      { command: '/status', description: 'Show status' },
    ];
    expect(slashSuggestions(cmds, '/poli', argumentsByCommand)[0]?.insert).toBe('/policy ');
    expect(slashSuggestions(cmds, '/stat', argumentsByCommand)[0]?.insert).toBe('/status');
  });

  it('does not suggest arguments after a complete value or a second token', () => {
    expect(slashSuggestions([], '/policy strict', argumentsByCommand)).toEqual([]);
    expect(slashSuggestions([], '/policy strict ', argumentsByCommand)).toEqual([]);
    expect(slashSuggestions([], '/policy strict extra', argumentsByCommand)).toEqual([]);
  });

  it('offers nothing for commands without choices', () => {
    expect(slashSuggestions(commands, '/run ls', argumentsByCommand)).toEqual([]);
  });

  it('reopens after a comma and hides values already chosen', () => {
    expect(
      slashSuggestions([], '/target node1,', argumentsByCommand).map((entry) => entry.label),
    ).toEqual(['node2', 'node3', 'tag:web']);
    expect(
      slashSuggestions([], '/target node1,node2,', argumentsByCommand).map(
        (entry) => entry.label,
      ),
    ).toEqual(['node3', 'tag:web']);
  });

  it('inserts a multi-value choice at the current segment', () => {
    expect(slashSuggestions([], '/target node1,', argumentsByCommand)[0]?.insert).toBe(
      '/target node1,node2',
    );
    expect(slashSuggestions([], '/target node1, n', argumentsByCommand)[0]?.insert).toBe(
      '/target node1, node2',
    );
  });

  it('hides the menu after a complete multi-value selection', () => {
    expect(slashSuggestions([], '/target node1,node2', argumentsByCommand)).toEqual([]);
  });

  it('keeps all exclusive', () => {
    expect(
      slashSuggestions([], '/target ', argumentsByCommand).map((entry) => entry.label),
    ).toEqual(['all', 'node1', 'node2', 'node3', 'tag:web']);
    expect(slashSuggestions([], '/target all,', argumentsByCommand)).toEqual([]);
    expect(
      slashSuggestions([], '/target node1,', argumentsByCommand).map((entry) => entry.label),
    ).not.toContain('all');
  });

  it('does not suggest inside complex target expressions', () => {
    expect(
      slashSuggestions([], '/target tag:web AND NOT tag:staging', argumentsByCommand),
    ).toEqual([]);
  });
});

describe('suggestion window', () => {
  it('shows everything when it fits', () => {
    expect(suggestionWindow(commands, 0, 10)).toEqual({ items: commands, start: 0 });
  });

  it('keeps the selected item visible in a small window', () => {
    expect(suggestionWindow(commands, 0, 2).items.map((entry) => entry.command)).toEqual([
      '/target',
      '/run',
    ]);
    expect(suggestionWindow(commands, 4, 2).items.map((entry) => entry.command)).toEqual([
      '/reconnect',
      '/help',
    ]);
    expect(suggestionWindow(commands, 4, 2).start).toBe(3);
  });

  it('handles an empty suggestion list', () => {
    expect(suggestionWindow([], 0, 8)).toEqual({ items: [], start: 0 });
  });
});
