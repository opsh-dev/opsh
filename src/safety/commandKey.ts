import { parseShell } from './shell.js';

/**
 * Canonical key for the session deny list. Re-parsing collapses whitespace,
 * line continuations, and command separators so re-typing the same denied
 * command with cosmetic changes cannot evade the memory. Syntax opsh cannot
 * parse falls back to whitespace collapsing, which is still stricter than the
 * raw string.
 */
export function normalizeCommandKey(source: string): string {
  const text = source.trim();
  if (!text) return '';
  try {
    const parsed = parseShell(text);
    if (parsed.commands.length === 0) return text.replace(/\s+/g, ' ');
    return parsed.commands
      .map(({ assignments, words }) => {
        const parts = [
          ...assignments.map((assignment) => `${assignment.name}=${assignment.value}`),
          ...words.map((word) => word.text),
        ];
        return parts.join(' ').trim();
      })
      .filter(Boolean)
      .join(' ; ');
  } catch {
    return text.replace(/\s+/g, ' ');
  }
}
