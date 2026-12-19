import { matchesChord, type KeyInput } from './keymap.js';

/** One row of the Keys view, with the chords of the actions it describes. */
interface KeyRow {
  keys: string;
  description: string;
  /** Absent when the native editor or the mouse handles the row. */
  chords?: Record<string, string | readonly string[]>;
}

/**
 * Every shortcut: the router can only use an action that has a row here, so
 * the in-app reference cannot miss one. A chord may appear in several rows
 * because each dialog, menu, and pane handles its own actions.
 */
export const KEY_BINDINGS = [
  { keys: 'Tab', description: 'Complete or switch focus', chords: { next: 'tab' } },
  {
    keys: 'Shift+Tab',
    description: 'Previous field; toggle plan/build',
    chords: { previous: 'shift+tab' },
  },
  { keys: '↑/↓', description: 'Move or prompt history', chords: { up: 'up', down: 'down' } },
  {
    keys: '←/→',
    description: 'Move the cursor or a choice',
    chords: { left: 'left', right: 'right' },
  },
  { keys: 'Home/End', description: 'Line or transcript ends', chords: { home: 'home', end: 'end' } },
  {
    keys: 'Backspace/Delete',
    description: 'Delete text',
    chords: { backspace: 'backspace', delete: 'delete' },
  },
  { keys: 'Ctrl+A / Ctrl+E', description: 'Prompt start / end' },
  { keys: '/', description: 'Show commands' },
  { keys: 'Drag', description: 'Select and copy text' },
  { keys: 'Space', description: 'Toggle target or menu item', chords: { toggle: 'space' } },
  {
    keys: 'c / x / r',
    description: 'Connect, disconnect, retry',
    chords: { connect: 'c', disconnect: 'x', reconnect: 'r' },
  },
  {
    keys: 'a / e / d',
    description: 'Add / edit / delete a host',
    chords: { addHost: 'a', editHost: 'e', deleteHost: 'd' },
  },
  { keys: 'g', description: 'Manage groups', chords: { groups: 'g' } },
  { keys: 'm', description: 'Move the host to a group', chords: { moveHost: 'm' } },
  { keys: 'n', description: 'Create a group', chords: { createGroup: 'n' } },
  {
    keys: 'Ctrl+←/→',
    description: 'Resize the focused sidebar',
    chords: { narrowSidebar: 'ctrl+left', widenSidebar: 'ctrl+right' },
  },
  { keys: 'Enter', description: 'Send, choose, or save', chords: { enter: 'return' } },
  { keys: 'Ctrl+J', description: 'Insert a newline' },
  {
    keys: 'Ctrl+C / Ctrl+U',
    description: 'Clear the prompt',
    chords: { clear: 'ctrl+c', clearPrompt: 'ctrl+u' },
  },
  {
    keys: 'Ctrl+Tab',
    description: 'Next tab; with Shift, previous',
    chords: { nextTab: 'ctrl+tab', previousTab: 'ctrl+shift+tab' },
  },
  {
    keys: 'Alt+1…9',
    description: 'Go to a session tab',
    chords: {
      selectTab: ['alt+1', 'alt+2', 'alt+3', 'alt+4', 'alt+5', 'alt+6', 'alt+7', 'alt+8', 'alt+9'],
    },
  },
  { keys: 'Ctrl+O', description: 'Toggle the newest turn', chords: { toggleTurn: 'ctrl+o' } },
  { keys: 'Ctrl+B', description: 'Show or hide the sidebar', chords: { toggleSidebar: 'ctrl+b' } },
  {
    keys: 'PgUp/PgDn',
    description: 'Scroll by a page',
    chords: { pageUp: 'pageup', pageDown: 'pagedown' },
  },
  {
    keys: 'Ctrl+PgUp/PgDn',
    description: 'Scroll the question text',
    chords: { questionUp: 'ctrl+pageup', questionDown: 'ctrl+pagedown' },
  },
  {
    keys: 'Ctrl+Home/End',
    description: 'Transcript top / follow',
    chords: { transcriptTop: 'ctrl+home', transcriptEnd: 'ctrl+end' },
  },
  { keys: 'Ctrl+P', description: 'Open or close this palette', chords: { palette: 'ctrl+p' } },
  {
    keys: 'Ctrl+D / Ctrl+R',
    description: 'Delete in /sessions or /runbooks; rename in /sessions',
    chords: { deleteSession: 'ctrl+d', renameSession: 'ctrl+r' },
  },
  { keys: 'e', description: 'Edit a menu field', chords: { editField: 'e' } },
  {
    keys: 'y / a / n / e',
    description: 'Approve / allow for task / deny / edit plan',
    chords: { approve: ['y', 'Y'], approveForTask: ['a', 'A'], deny: ['n', 'N'], editPlan: ['e', 'E'] },
  },
  { keys: 'Ctrl+S', description: 'Approve an edited plan', chords: { savePlan: 'ctrl+s' } },
  { keys: 'c', description: 'Copy an open answer or report', chords: { copy: ['c', 'C'] } },
  { keys: 'Esc', description: 'Back; twice stops the task', chords: { escape: 'escape' } },
] as const satisfies readonly KeyRow[];

type ChordsOf<Row> = Row extends { chords: infer Chords } ? keyof Chords : never;
export type KeyAction = ChordsOf<(typeof KEY_BINDINGS)[number]>;

/**
 * What one pane or dialog does for each action. A handler returns false when
 * it does not claim the key, which then reaches the next action or the native
 * editor. `index` is the position of the chord among the action's chords.
 */
export type KeyHandlers = { [Action in KeyAction]?: (index: number) => boolean | void };

const CHORDS = new Map<string, readonly string[]>(
  (KEY_BINDINGS as readonly KeyRow[]).flatMap((row) =>
    Object.entries(row.chords ?? {}).map(
      ([action, chords]) => [action, typeof chords === 'string' ? [chords] : chords] as const,
    ),
  ),
);

/** Run the handler for a key; returns whether one claimed it. */
export function dispatchKey(key: KeyInput, handlers: KeyHandlers): boolean {
  const matches = Object.entries(handlers).flatMap(([action, run]) => {
    const chords = CHORDS.get(action)!;
    const index = chords.findIndex((chord) => matchesChord(chord, key));
    return index < 0 ? [] : [{ run, index, modifiers: chords[index]!.split('+').length }];
  });
  // `ctrl+tab` also matches `tab`: the chord that names more modifiers wins.
  matches.sort((a, b) => b.modifiers - a.modifiers);
  return matches.some(({ run, index }) => run(index) !== false);
}
