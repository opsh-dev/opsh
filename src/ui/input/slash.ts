export interface SlashCommand {
  command: string;
  description: string;
}

export type SuggestionKind = 'command' | 'mention-file' | 'mention-folder';

export interface Suggestion {
  /** Text shown in the menu and used as the stable identity. */
  label: string;
  description: string;
  /** Prompt text inserted when the suggestion is chosen. */
  insert: string;
  kind: SuggestionKind;
  /** For mentions, the workspace-relative path with a trailing slash for folders. */
  mentionPath?: string;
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
  const query = input.toLowerCase();
  // Keep the completed command visible and first, so Enter still runs the
  // command that was typed, while longer prefix matches remain selectable.
  // Hiding the menu entirely made `/run` disappear behind `/runbooks` and
  // other longer prefixes.
  return commandSuggestions(commands, input).sort((a, b) => {
    const aExact = a.label.toLowerCase() === query;
    const bExact = b.label.toLowerCase() === query;
    if (aExact !== bExact) return aExact ? -1 : 1;
    return a.label.toLowerCase().localeCompare(b.label.toLowerCase());
  });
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

/**
 * A window that only scrolls when the selection leaves it. Hovering a row keeps
 * the rows under the mouse still; centering on every change makes the row under
 * the pointer shift and can oscillate between two selections.
 */
export function stableSuggestionWindow<T>(
  suggestions: readonly T[],
  index: number,
  limit: number,
  previousStart = 0,
): SuggestionWindow<T> {
  const size = Math.max(1, Math.min(limit, suggestions.length));
  if (suggestions.length <= size) return { items: [...suggestions], start: 0 };

  const selected = Math.max(0, Math.min(index, suggestions.length - 1));
  const maxStart = suggestions.length - size;
  let start = Math.max(0, Math.min(previousStart, maxStart));
  if (selected < start) start = selected;
  else if (selected >= start + size) start = selected - size + 1;
  return { items: suggestions.slice(start, start + size), start };
}
