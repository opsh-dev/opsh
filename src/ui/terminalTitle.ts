/**
 * Terminal title support. OSC 0 is the widely supported xterm sequence for
 * setting both the tab/window title and the icon name:
 *
 *   ESC ] 0 ; <title> BEL
 *
 * Terminals that do not understand OSC 0 ignore it.
 */
const OSC = '\x1b]';
const BEL = '\x07';
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g;
const MAX_TITLE_LENGTH = 64;

/** Remove characters that could break or inject terminal escape sequences. */
export function sanitizeTerminalTitle(title: string): string {
  return title.replace(CONTROL_CHARS, ' ').trim();
}

/** Build the OSC 0 sequence for a title. An empty title clears it. */
export function terminalTitleSequence(title: string): string {
  return `${OSC}0;${sanitizeTerminalTitle(title)}${BEL}`;
}

/** Compact, human-readable target description used in the tab title. */
export function targetTitle(targetExpression: string, targetHosts: readonly string[]): string {
  const expression = targetExpression.trim();
  if (!expression || expression === 'all') {
    return targetHosts.length ? `all hosts (${targetHosts.length})` : 'all hosts';
  }
  if (expression === 'manual') {
    if (targetHosts.length === 0) return 'no hosts';
    if (targetHosts.length <= 3) return targetHosts.join(',');
    return `${targetHosts.length} hosts`;
  }
  return expression;
}

/** Title shown in the terminal tab while the TUI runs, e.g. `opsh · web-01,web-02`. */
export function opshTerminalTitle(targetExpression: string, targetHosts: readonly string[]): string {
  const title = `opsh · ${targetTitle(targetExpression, targetHosts)}`;
  const chars = Array.from(title);
  if (chars.length <= MAX_TITLE_LENGTH) return title;
  return `${chars.slice(0, MAX_TITLE_LENGTH - 1).join('')}…`;
}

/** Update the tab/window title when stdout is a terminal. */
export function writeTerminalTitle(title: string): void {
  if (!process.stdout.isTTY) return;
  try {
    process.stdout.write(terminalTitleSequence(title));
  } catch {
    // Title support is best-effort.
  }
}
