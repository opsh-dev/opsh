export interface SlashCommand {
  command: string;
  description: string;
  needsArg?: boolean;
}

export interface ArgumentChoice {
  value: string;
  description: string;
}

/** Argument values keyed by slash command, used for continuation completion. */
export type ArgumentChoices = Record<string, readonly ArgumentChoice[]>;

export interface Suggestion {
  /** Text shown in the menu and used as the stable identity. */
  label: string;
  description: string;
  /** Full prompt text inserted when the suggestion is chosen. */
  insert: string;
  kind: 'command' | 'argument';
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
  argumentChoices: ArgumentChoices,
): Suggestion[] {
  const query = slashQuery(input);
  if (!query) return [];
  return commands
    .filter((entry) => entry.command.toLowerCase().startsWith(query))
    .map((entry) => {
      const takesArgument =
        entry.needsArg === true || (argumentChoices[entry.command]?.length ?? 0) > 0;
      return {
        label: entry.command,
        description: entry.description,
        insert: takesArgument ? `${entry.command} ` : entry.command,
        kind: 'command' as const,
      };
    });
}

function argumentSuggestions(
  input: string,
  choices: ArgumentChoices,
): Suggestion[] {
  const match = /^\/([^\s]+)(?:\s(.*))?$/s.exec(input);
  const command = match?.[1];
  if (!match || command === undefined || match[2] === undefined) return [];
  const values = choices[`/${command.toLowerCase()}`];
  if (!values || values.length === 0) return [];

  const rest = match[2];
  // Only complete the current single argument token. Multi-token expressions
  // such as target filters stay manual once a space or second token appears.
  if (/\s/.test(rest)) return [];

  const query = rest.toLowerCase();
  const prefix = input.slice(0, input.length - rest.length);
  return values
    .filter((choice) => choice.value.toLowerCase().startsWith(query))
    .map((choice) => ({
      label: choice.value,
      description: choice.description,
      insert: prefix + choice.value,
      kind: 'argument' as const,
    }));
}

/** Return command suggestions, or argument continuations when the prompt holds a command and an argument. */
export function slashSuggestions(
  commands: readonly SlashCommand[],
  input: string,
  argumentChoices: ArgumentChoices = {},
): Suggestion[] {
  if (!input.startsWith('/')) return [];
  const commandsForInput = commandSuggestions(commands, input, argumentChoices);
  if (commandsForInput.length > 0) {
    // Hide the menu once the prompt already holds a complete command.
    return commandsForInput.filter((suggestion) => suggestion.label !== input);
  }
  // Hide it again once the chosen argument value fills the prompt.
  return argumentSuggestions(input, argumentChoices).filter(
    (suggestion) => suggestion.insert !== input,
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
