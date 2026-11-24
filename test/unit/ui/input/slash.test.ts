import { describe, expect, it } from 'vitest';
import {
  slashQuery,
  slashSuggestions,
  stableSuggestionWindow,
  suggestionWindow,
  type SlashCommand,
} from '../../../../src/ui/input/slash.js';

const commands: SlashCommand[] = [
  { command: '/target', description: 'Set target' },
  { command: '/run', description: 'Run directly' },
  { command: '/models', description: 'Choose a model' },
  { command: '/reset', description: 'Reset the session' },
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
    expect(slashSuggestions(commands, '/re').map((entry) => entry.label)).toEqual(['/reset']);
    expect(slashSuggestions(commands, '/TAR').map((entry) => entry.label)).toEqual(['/target']);
    expect(slashSuggestions(commands, '/zzz')).toEqual([]);
  });

  it('shows all commands for a bare slash', () => {
    expect(slashSuggestions(commands, '/').length).toBe(5);
  });

  it('lists commands alphabetically', () => {
    expect(slashSuggestions(commands, '/').map((entry) => entry.label)).toEqual([
      '/help',
      '/models',
      '/reset',
      '/run',
      '/target',
    ]);
  });

  it('hides the menu once the command is complete', () => {
    expect(slashSuggestions(commands, '/target')).toEqual([]);
    expect(slashSuggestions(commands, '/models')).toEqual([]);
    expect(slashSuggestions(commands, '/help')).toEqual([]);
  });

  it('never adds a trailing space because commands take no arguments', () => {
    expect(slashSuggestions(commands, '/targ')[0]?.insert).toBe('/target');
    expect(slashSuggestions(commands, '/mode')[0]?.insert).toBe('/models');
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
      '/reset',
      '/help',
    ]);
    expect(suggestionWindow(commands, 4, 2).start).toBe(3);
  });

  it('handles an empty suggestion list', () => {
    expect(suggestionWindow([], 0, 8)).toEqual({ items: [], start: 0 });
  });

  it('keeps a stable window while the selection stays inside it', () => {
    const items = Array.from({ length: 10 }, (_, index) => index);
    expect(stableSuggestionWindow(items, 1, 4, 0)).toEqual({
      items: [0, 1, 2, 3],
      start: 0,
    });
    expect(stableSuggestionWindow(items, 2, 4, 0)).toEqual({
      items: [0, 1, 2, 3],
      start: 0,
    });
  });

  it('scrolls a stable window only when the selection leaves it', () => {
    const items = Array.from({ length: 10 }, (_, index) => index);
    expect(stableSuggestionWindow(items, 4, 4, 0)).toEqual({
      items: [1, 2, 3, 4],
      start: 1,
    });
    expect(stableSuggestionWindow(items, 6, 4, 4)).toEqual({
      items: [4, 5, 6, 7],
      start: 4,
    });
    expect(stableSuggestionWindow(items, 9, 4, 4)).toEqual({
      items: [6, 7, 8, 9],
      start: 6,
    });
  });
});
