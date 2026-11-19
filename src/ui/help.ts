export type PaletteView = 'commands' | 'keys';

export interface KeyBinding {
  keys: string;
  description: string;
}

/** In-app shortcut reference shown by the Keys view of the command palette. */
export const KEY_BINDINGS: readonly KeyBinding[] = [
  { keys: 'Tab', description: 'Complete a suggestion, switch prompt/sidebar focus, move to the next host-form field, or switch a command menu field' },
  { keys: 'Shift+Tab', description: 'Previous field in a host form' },
  { keys: '↑/↓', description: 'Navigate hosts; prompt history or lines; host-form fields; answer choices; plan lines or approval scroll' },
  { keys: '←/→', description: 'Move the prompt, host-form, or plan cursor' },
  { keys: 'Home/End', description: 'Prompt/host-form or plan line start/end; transcript top/bottom in the sidebar' },
  { keys: 'Backspace/Delete', description: 'Delete text before/at the prompt, host-form, or plan cursor' },
  { keys: 'Ctrl+A / Ctrl+E', description: 'Prompt start / end' },
  { keys: '/', description: 'Show slash command suggestions' },
  { keys: 'Drag', description: 'Select transcript or prompt text; copies on release and stays selected until click/Esc (Shift+drag for native selection)' },
  { keys: 'Space', description: 'Toggle the selected host in the target set, or an item in a command menu' },
  { keys: 'c / x / r', description: 'Connect / disconnect / reconnect the selected host' },
  { keys: 'a / e / d', description: 'Add / edit / delete the selected host' },
  { keys: 'g', description: 'Open the group picker (rename, delete, move groups up/down)' },
  { keys: 'm', description: 'Move the selected host to another group' },
  { keys: 'n', description: 'Create a group' },
  { keys: 'Ctrl+←/→', description: 'Resize the sidebar while it has focus (session only)' },
  { keys: 'Enter', description: 'Send input; run a highlighted slash command; save a host form; choose an answer; add a line in the plan editor' },
  { keys: 'Ctrl+J', description: 'Insert a newline (Shift+Enter on supported terminals)' },
  { keys: 'Ctrl+X / Ctrl+U', description: 'Clear the prompt' },
  { keys: 'Ctrl+C', description: 'Stop the running task; clear the prompt when idle' },
  { keys: 'Ctrl+O', description: 'Collapse or expand the newest agent turn (thinking + tool trace)' },
  { keys: 'Ctrl+B', description: 'Show or hide the hosts sidebar' },
  { keys: 'PgUp/PgDn', description: 'Scroll the transcript or a long approval/plan by a page' },
  { keys: 'Ctrl+Home/End', description: 'Transcript top / follow new output' },
  { keys: 'Ctrl+P', description: 'Open this command palette and keys reference' },
  { keys: 'y / n / e', description: 'Approve / deny / edit a pending request' },
  { keys: 'Ctrl+S', description: 'Approve an inline-edited plan' },
  { keys: 'Esc', description: 'Cancel a modal/menu, clear a selection, leave the sidebar, or press twice to cancel a running task' },
];
