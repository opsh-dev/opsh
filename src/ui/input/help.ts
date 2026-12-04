export interface KeyBinding {
  keys: string;
  description: string;
}

/** In-app shortcut reference shown by the Keys view of the command palette. */
export const KEY_BINDINGS: readonly KeyBinding[] = [
  { keys: 'Tab', description: 'Complete or switch focus' },
  { keys: 'Shift+Tab', description: 'Previous field; toggle plan/build' },
  { keys: '↑/↓', description: 'Move or prompt history' },
  { keys: '←/→', description: 'Move the text cursor' },
  { keys: 'Home/End', description: 'Line or transcript ends' },
  { keys: 'Backspace/Delete', description: 'Delete text' },
  { keys: 'Ctrl+A / Ctrl+E', description: 'Prompt start / end' },
  { keys: '/', description: 'Show commands' },
  { keys: 'Drag', description: 'Select and copy text' },
  { keys: 'Space', description: 'Toggle target or menu item' },
  { keys: 'c / x / r', description: 'Connect, disconnect, retry' },
  { keys: 'a / e / d', description: 'Add / edit / delete a host' },
  { keys: 'g', description: 'Manage groups' },
  { keys: 'm', description: 'Move the host to a group' },
  { keys: 'n', description: 'Create a group' },
  { keys: 'Ctrl+←/→', description: 'Resize the focused sidebar' },
  { keys: 'Enter', description: 'Send, choose, or save' },
  { keys: 'Ctrl+J', description: 'Insert a newline' },
  { keys: 'Ctrl+C / Ctrl+U', description: 'Clear the prompt' },
  { keys: 'Ctrl+O', description: 'Toggle the newest turn' },
  { keys: 'Ctrl+B', description: 'Show or hide the sidebar' },
  { keys: 'PgUp/PgDn', description: 'Scroll by a page' },
  { keys: 'Ctrl+Home/End', description: 'Transcript top / follow' },
  { keys: 'Ctrl+P', description: 'Open or close this palette' },
  { keys: 'y / n / e', description: 'Approve / deny / edit plan' },
  { keys: 'Ctrl+S', description: 'Approve an edited plan' },
  { keys: 'Esc', description: 'Back; twice stops the task' },
];
