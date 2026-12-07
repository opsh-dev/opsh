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

/**
 * Number of visual lines after word-wrapping at `width`. Long words that do
 * not fit are hard-broken. This estimates the native text renderable's layout
 * for sizing the answer chooser; it does not preserve repeated spaces.
 */
export function wrappedWordLineCount(text: string, width: number): number {
  const budget = Math.max(1, Math.trunc(width));
  let total = 0;
  for (const logical of text.replace(/\r\n/g, '\n').split('\n')) {
    const words = logical.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      total += 1;
      continue;
    }
    let lines = 0;
    let used = 0;
    for (const word of words) {
      const length = Array.from(word).length;
      if (used === 0) {
        if (length <= budget) {
          used = length;
        } else {
          lines += Math.floor((length - 1) / budget);
          used = length % budget || budget;
        }
        continue;
      }
      if (used + 1 + length <= budget) {
        used += 1 + length;
        continue;
      }
      lines += 1;
      if (length <= budget) {
        used = length;
      } else {
        lines += Math.floor((length - 1) / budget);
        used = length % budget || budget;
      }
    }
    total += lines + 1;
  }
  return Math.max(1, total);
}

/** Text width inside the prompt after horizontal padding and the prefix. */
export function promptTextWidth(boxWidth: number): number {
  return Math.max(10, boxWidth - 6);
}
