import { describe, expect, it } from 'vitest';
import {
  slashQuery,
  slashSuggestions,
  suggestionWindow,
  type SlashCommand,
} from '../../src/ui/slash.js';

const commands: SlashCommand[] = [
  { command: '/target', description: 'Set target' },
  { command: '/run', description: 'Run directly' },
  { command: '/model', description: 'Choose a model' },
  { command: '/reconnect', description: 'Reconnect a host' },
  { command: '/help', description: 'Show help' },
];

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

  it('never adds a trailing space because commands take no arguments', () => {
    expect(slashSuggestions(commands, '/targ')[0]?.insert).toBe('/target');
    expect(slashSuggestions(commands, '/mode')[0]?.insert).toBe('/model');
  });

  it('offers nothing once the prompt contains an argument', () => {
    expect(slashSuggestions(commands, '/target ')).toEqual([]);
    expect(slashSuggestions(commands, '/target web-01')).toEqual([]);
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
