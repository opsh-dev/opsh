import { GLYPHS } from '../design.js';
/** Maximum characters of one host stream kept in a transcript item. */
export const MAX_TRANSCRIPT_OUTPUT_CHARS = 256 * 1024;

function truncationNote(omitted: number): string {
  return `\n${GLYPHS.ellipsis} [${omitted} characters omitted from the transcript; full output is in the task history] ${GLYPHS.ellipsis}\n`;
}

/**
 * Keep the first and last part of a completed stream. The transcript only
 * needs enough text for the visible preview, so retaining the whole output
 * would make every redraw scan it again.
 */
export function capHostOutput(text: string): string {
  if (text.length <= MAX_TRANSCRIPT_OUTPUT_CHARS) return text;
  const note = truncationNote(text.length - MAX_TRANSCRIPT_OUTPUT_CHARS);
  const budget = Math.max(0, MAX_TRANSCRIPT_OUTPUT_CHARS - note.length);
  const head = Math.floor(budget * 0.6);
  const tail = budget - head;
  return `${text.slice(0, head)}${note}${tail > 0 ? text.slice(-tail) : ''}`;
}

/**
 * Append live output without letting an unbounded command grow the transcript.
 * Once the cap is reached, later chunks are ignored live; the final
 * `host-complete` event replaces the item with a head+tail preview.
 */
export function appendHostChunk(current: string, chunk: string): string {
  if (current.length >= MAX_TRANSCRIPT_OUTPUT_CHARS) return current;
  const next = current + chunk;
  return next.length <= MAX_TRANSCRIPT_OUTPUT_CHARS ? next : capHostOutput(next);
}
