export interface FileEdit {
  old_text: string;
  new_text: string;
  replace_all?: boolean;
}

export type ApplyEditsResult = { ok: true; content: string } | { ok: false; error: string };

/** Replace one exact match, or every match with `replace_all`. */
export function applyEdit(content: string, edit: FileEdit): ApplyEditsResult {
  if (!edit.old_text) return { ok: false, error: 'old_text must be a non-empty string' };
  // Splitting instead of `replace` keeps `$` sequences in new_text literal.
  const parts = content.split(edit.old_text);
  const matches = parts.length - 1;
  if (matches === 0) return { ok: false, error: 'old_text was not found' };
  if (matches > 1 && !edit.replace_all) {
    return {
      ok: false,
      error: `old_text must match exactly once; found ${matches} matches. Set replace_all true to replace every occurrence`,
    };
  }
  return { ok: true, content: parts.join(edit.new_text) };
}

/** Apply ordered exact edits to one file. No write happens unless every edit succeeds. */
export function applyEdits(content: string, edits: readonly FileEdit[]): ApplyEditsResult {
  let next = content;
  for (const [index, edit] of edits.entries()) {
    const applied = applyEdit(next, edit);
    if (!applied.ok) return { ok: false, error: `edit ${index + 1}: ${applied.error}` };
    next = applied.content;
  }
  if (next === content) return { ok: false, error: 'the edits made no changes' };
  return { ok: true, content: next };
}
