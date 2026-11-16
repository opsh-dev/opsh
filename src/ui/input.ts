interface VisualLine {
  text: string;
}

function visualLines(text: string, width: number): VisualLine[] {
  const budget = Math.max(1, Math.trunc(width));
  const lines: VisualLine[] = [];
  for (const logical of text.split('\n')) {
    const chars = Array.from(logical);
    if (chars.length === 0) {
      lines.push({ text: '' });
      continue;
    }
    for (let start = 0; start < chars.length; start += budget) {
      lines.push({ text: chars.slice(start, start + budget).join('') });
    }
  }
  return lines;
}

/** Number of visual lines after hard-wrapping at `width`. */
export function wrappedLineCount(text: string, width: number): number {
  return visualLines(text, width).length;
}

/** Text width inside the prompt after horizontal padding and the prefix. */
export function promptTextWidth(boxWidth: number): number {
  return Math.max(10, boxWidth - 6);
}
