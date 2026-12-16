/** The subset of OpenTUI's KeyEvent that the router reads. */
export interface KeyInput {
  name: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  sequence: string;
}

/** Text typed by a key, or an empty string for a chord or a named key. */
export function typedText(key: KeyInput): string {
  if (key.ctrl || key.meta) return '';
  if (key.name === 'space') return ' ';
  // Control characters and escape sequences belong to named keys.
  return /^[\x00-\x1f\x7f]/.test(key.sequence) ? '' : key.sequence;
}

/**
 * Match a chord such as `ctrl+p`, `shift+tab`, `pageup`, or `y`. A single
 * character means exactly that character, without Ctrl or Alt. For other
 * chords, modifiers that the chord does not name are ignored.
 */
export function matchesChord(chord: string, key: KeyInput): boolean {
  const modifiers = chord.split('+');
  const name = modifiers.pop()!;
  if (modifiers.length === 0 && name.length === 1) return typedText(key) === name;
  if (modifiers.length === 0 && name === 'space') return typedText(key) === ' ';
  if (modifiers.includes('ctrl') && !key.ctrl) return false;
  if (modifiers.includes('shift') && !key.shift) return false;
  if (modifiers.includes('alt') && !key.meta) return false;
  // Some terminals report Enter as a line feed.
  if (name === 'return' && (key.name === 'linefeed' || key.sequence === '\r')) return true;
  return key.name.toLowerCase() === name;
}
