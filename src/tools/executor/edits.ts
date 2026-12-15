export interface FileEdit {
  old_text: string;
  new_text: string;
  replace_all?: boolean;
}

export type ApplyEditsResult =
  | { ok: true; content: string }
  | { ok: false; error: string; index: number };

function occurrences(content: string, search: string): number {
  let count = 0;
  let index = 0;
  while ((index = content.indexOf(search, index)) !== -1) {
    count += 1;
    index += search.length;
  }
  return count;
}

/** Apply ordered exact edits to one file. No write happens unless every edit succeeds. */
export function applyEdits(content: string, edits: readonly FileEdit[]): ApplyEditsResult {
  let next = content;
  for (const [index, edit] of edits.entries()) {
    if (!edit.old_text) return { ok: false, error: 'old_text must be a non-empty string', index };
    const count = occurrences(next, edit.old_text);
    if (edit.replace_all ? count === 0 : count !== 1) {
      return {
        ok: false,
        index,
        error: edit.replace_all
          ? `edit ${index + 1}: old_text was not found`
          : `edit ${index + 1}: old_text must match exactly once; found ${count} matches`,
      };
    }
    next = edit.replace_all
      ? next.split(edit.old_text).join(edit.new_text)
      : (() => {
          const first = next.indexOf(edit.old_text);
          return `${next.slice(0, first)}${edit.new_text}${next.slice(first + edit.old_text.length)}`;
        })();
  }
  return { ok: true, content: next };
}
