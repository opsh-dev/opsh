import type { Workspace, WorkspaceEntry } from '../../core/workspace.js';
import type { Suggestion } from './slash.js';

/** The `@token` containing the cursor, if any. */
export interface ActiveMention {
  /** Index of the `@` in the prompt string. */
  start: number;
  /** End of the token, excluding whitespace. */
  end: number;
  /** Text between `@` and the cursor. */
  query: string;
}

export interface MentionRange {
  start: number;
  end: number;
  token: string;
}

export interface MentionDeletion extends MentionRange {
  /** Start of the range to remove, including one adjacent space. */
  removeStart: number;
  /** End of the range to remove, including one adjacent space. */
  removeEnd: number;
}

/**
 * Return the mention token under the cursor. A token starts with `@` at the
 * beginning of the prompt or after whitespace and ends at the next whitespace.
 */
export function activeMention(input: string, cursor = input.length): ActiveMention | undefined {
  const position = Math.max(0, Math.min(cursor, input.length));
  let start = position;
  while (start > 0 && !/\s/.test(input[start - 1]!)) start -= 1;
  if (input[start] !== '@') return undefined;
  let end = start + 1;
  while (end < input.length && !/\s/.test(input[end]!)) end += 1;
  if (position <= start || position > end) return undefined;
  return { start, end, query: input.slice(start + 1, position) };
}

/** Ranges of the selected mentions that are still present in the prompt. */
export function mentionRanges(input: string, tokens: readonly string[]): MentionRange[] {
  if (tokens.length === 0) return [];
  const known = new Set(tokens);
  const ranges: MentionRange[] = [];
  for (const match of input.matchAll(/(^|\s)(@\S+)/g)) {
    const token = match[2]!;
    if (!known.has(token)) continue;
    const start = (match.index ?? 0) + match[1]!.length;
    ranges.push({ start, end: start + token.length, token });
  }
  return ranges;
}

/** Mention tokens present in text, used when a recalled prompt restores its styling. */
export function mentionTokensInText(input: string): string[] {
  return [...input.matchAll(/(^|\s)(@\S+)/g)].map((match) => match[2]!);
}

/** Replace the active mention token and leave the cursor after one trailing space. */
export function insertMention(
  input: string,
  active: ActiveMention,
  insert: string,
): { input: string; cursor: number } {
  const before = input.slice(0, active.start);
  const after = input.slice(active.end);
  const separator = after.startsWith(' ') ? '' : ' ';
  return {
    input: `${before}${insert}${separator}${after}`,
    cursor: before.length + insert.length + 1,
  };
}

/**
 * The whole token being deleted, plus one adjacent space so removal does not
 * leave a double gap. Backspace over the trailing space itself is not a hit.
 */
export function mentionDeletion(
  input: string,
  cursor: number,
  direction: 'backward' | 'forward',
  tokens: readonly string[],
): MentionDeletion | undefined {
  const hit = mentionRanges(input, tokens).find((range) =>
    direction === 'backward'
      ? cursor > range.start && cursor <= range.end
      : cursor >= range.start && cursor < range.end,
  );
  if (!hit) return undefined;
  let removeStart = hit.start;
  let removeEnd = hit.end;
  if (input[removeEnd] === ' ') removeEnd += 1;
  else if (input[removeStart - 1] === ' ') removeStart -= 1;
  return { ...hit, removeStart, removeEnd };
}

/** Reward contiguous character matches, like a lightweight fuzzysort. */
function subsequenceScore(path: string, query: string): number | undefined {
  let index = 0;
  let score = 0;
  let previous = -2;
  for (const char of query) {
    const found = path.indexOf(char, index);
    if (found < 0) return undefined;
    if (found === previous + 1) score += 6;
    previous = found;
    index = found + 1;
  }
  return score;
}

/**
 * Score a workspace-relative path against the mention query. Baseline matches
 * prefer the basename, then the full path, then a subsequence across folders.
 */
export function mentionScore(path: string, query: string): number | undefined {
  if (!query) return 0;
  const target = path.toLowerCase();
  const needle = query.toLowerCase();
  const name = target.slice(target.lastIndexOf('/') + 1);
  if (name === needle) return 12_000;
  if (name.startsWith(needle)) return 10_000 - name.length;
  const nameIndex = name.indexOf(needle);
  if (nameIndex >= 0) return 8_000 - nameIndex - name.length;
  if (target.startsWith(needle)) return 7_000 - target.length;
  const pathIndex = target.indexOf(needle);
  if (pathIndex >= 0) return 6_000 - pathIndex - target.length;
  const subsequence = subsequenceScore(target, needle);
  if (subsequence === undefined) return undefined;
  return 1_000 + subsequence - target.length;
}

/**
 * Recursively search workspace files and folders. Paths are ranked with a
 * small fuzzysort-style scorer, so a query can match part of a folder name or
 * characters spread across nested paths.
 */
export function mentionSuggestions(
  workspace: Workspace,
  query: string,
  limit = 50,
): Suggestion[] {
  const normalized = query.replace(/\\/g, '/').replace(/^\/+/, '');
  let entries: WorkspaceEntry[];
  try {
    entries = workspace.listTreeSync();
  } catch {
    return [];
  }
  return entries
    .map((entry) => ({ entry, score: mentionScore(entry.path, normalized) }))
    .filter((item): item is { entry: WorkspaceEntry; score: number } => item.score !== undefined)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.path.length - b.entry.path.length ||
        a.entry.path.localeCompare(b.entry.path),
    )
    .slice(0, limit)
    .map(({ entry }) => {
      const isDirectory = entry.type === 'directory';
      const insertion = `${entry.path}${isDirectory ? '/' : ''}`;
      return {
        label: insertion,
        description: '',
        insert: `@${insertion}`,
        kind: isDirectory ? 'mention-folder' : 'mention-file',
        mentionPath: insertion,
      } satisfies Suggestion;
    });
}
