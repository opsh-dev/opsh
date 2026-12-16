import { UserError } from '../util/errors.js';

export type FlagValue = string | true;

export interface ParsedArgs {
  flags: Map<string, FlagValue>;
  positional: string[];
  /** Values for options declared as repeatable, in occurrence order. */
  repeatable: Map<string, string[]>;
}

export interface ParseArgsOptions {
  /** Options that take a value and collect every occurrence in order. */
  repeatable?: readonly string[];
}

/**
 * Parse command-line flags and positional arguments. `--flag value`,
 * `--flag=value`, repeatable options, and the `--` terminator are supported.
 */
export function parseArgs(args: string[], options: ParseArgsOptions = {}): ParsedArgs {
  const flags = new Map<string, FlagValue>();
  const positional: string[] = [];
  const repeatable = new Map<string, string[]>();
  const repeatableFlags = new Set(options.repeatable ?? []);

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }

    const equals = arg.indexOf('=');
    const key = equals >= 0 ? arg.slice(2, equals) : arg.slice(2);
    if (!key) {
      positional.push(arg);
      continue;
    }

    if (repeatableFlags.has(key)) {
      let value: string | undefined;
      if (equals >= 0) {
        value = arg.slice(equals + 1);
      } else {
        const next = args[index + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new UserError(`--${key} requires a value`);
        }
        value = next;
        index++;
      }
      const values = repeatable.get(key) ?? [];
      values.push(value);
      repeatable.set(key, values);
      continue;
    }

    if (equals >= 0) {
      flags.set(key, arg.slice(equals + 1));
      continue;
    }
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(key, next);
      index++;
    } else {
      flags.set(key, true);
    }
  }

  return { flags, positional, repeatable };
}
