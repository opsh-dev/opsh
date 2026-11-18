export interface SlashCommand {
  command: string;
  description: string;
}

export interface Suggestion {
  /** Text shown in the menu and used as the stable identity. */
  label: string;
  description: string;
  /** Full prompt text inserted when the suggestion is chosen. */
  insert: string;
  kind: 'command';
}

/** Return the slash prefix to filter, or undefined when the prompt is not a command word. */
export function slashQuery(input: string): string | undefined {
  if (!input.startsWith('/')) return undefined;
  if (/\s/.test(input)) return undefined;
  return input.toLowerCase();
}

function commandSuggestions(
  commands: readonly SlashCommand[],
  input: string,
): Suggestion[] {
  const query = slashQuery(input);
  if (!query) return [];
  return commands
    .filter((entry) => entry.command.toLowerCase().startsWith(query))
    .map((entry) => ({
      label: entry.command,
      description: entry.description,
      insert: entry.command,
      kind: 'command' as const,
    }))
    .sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
}

/**
 * Return command suggestions. Arguments are not completed inline because every
 * command parameter is chosen from a menu.
 */
export function slashSuggestions(
  commands: readonly SlashCommand[],
  input: string,
): Suggestion[] {
  if (!input.startsWith('/')) return [];
  return commandSuggestions(commands, input).filter(
    (suggestion) => suggestion.label !== input,
  );
}

export interface SuggestionWindow<T> {
  items: T[];
  start: number;
}

/** Return the visible slice around the selected suggestion. */
export function suggestionWindow<T>(
  suggestions: readonly T[],
  index: number,
  limit: number,
): SuggestionWindow<T> {
  const size = Math.max(1, Math.min(limit, suggestions.length));
  if (suggestions.length <= size) return { items: [...suggestions], start: 0 };

  const selected = Math.max(0, Math.min(index, suggestions.length - 1));
  const start = Math.max(0, Math.min(selected - Math.floor(size / 2), suggestions.length - size));
  return { items: suggestions.slice(start, start + size), start };
}
