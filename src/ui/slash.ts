export interface SlashCommand {
  command: string;
  description: string;
  needsArg?: boolean;
}

/** Return the slash prefix to filter, or undefined when the prompt is not a command word. */
export function slashQuery(input: string): string | undefined {
  if (!input.startsWith('/')) return undefined;
  if (/\s/.test(input)) return undefined;
  return input.toLowerCase();
}

/** Filter slash commands by the current prompt. */
export function slashSuggestions<T extends SlashCommand>(commands: readonly T[], input: string): T[] {
  const query = slashQuery(input);
  if (!query) return [];
  return commands.filter((entry) => entry.command.toLowerCase().startsWith(query));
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
