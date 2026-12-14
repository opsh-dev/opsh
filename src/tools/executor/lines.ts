export interface LineSlice {
  text: string;
  start: number;
  end: number;
  totalLines: number;
  next?: number;
  truncated: boolean;
}

/** Slice a text file by 1-based lines and prefix each displayed line with its number. */
export function sliceLines(content: string, lineOffset: number, lineLimit: number): LineSlice {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  // A trailing newline creates one empty sentinel line; it is not content.
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  const totalLines = lines.length;
  const start = Math.max(1, Math.floor(lineOffset));
  const limit = Math.max(1, Math.floor(lineLimit));
  const first = Math.min(start, totalLines + 1);
  const end = Math.min(totalLines, first + limit - 1);
  const selected = lines.slice(first - 1, end);
  return {
    text: selected.map((line, index) => `${first + index}: ${line}`).join('\n'),
    start: first,
    end,
    totalLines,
    ...(end < totalLines ? { next: end + 1 } : {}),
    truncated: end < totalLines || first > 1,
  };
}
