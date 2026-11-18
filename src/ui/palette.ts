import type { CommandMenuKind } from './state.js';

export interface CommandSpec {
  command: string;
  description: string;
  /** Slash commands that need a parameter open this picker instead. */
  menu?: CommandMenuKind;
}

/**
 * Single source of truth for slash commands. The prompt suggestions, command
 * palette, and dispatcher all read this list.
 */
export const PALETTE_COMMANDS: readonly CommandSpec[] = [
  { command: '/target', description: 'Choose the target hosts, tags, or groups', menu: 'target' },
  { command: '/run', description: 'Run a command directly on the target without the LLM', menu: 'run' },
  { command: '/model', description: 'Choose the active model', menu: 'model' },
  { command: '/themes', description: 'Preview and apply a color theme' },
  { command: '/effort', description: 'Choose the reasoning effort', menu: 'effort' },
  { command: '/policy', description: 'Choose the approval policy', menu: 'policy' },
  { command: '/status', description: 'Show mode, model, target, hosts, and usage' },
  { command: '/sidebar', description: 'Show or hide the hosts sidebar' },
  { command: '/hosts', description: 'List hosts and connection status' },
  { command: '/connect', description: 'Connect hosts', menu: 'connect' },
  { command: '/disconnect', description: 'Disconnect hosts', menu: 'disconnect' },
  { command: '/reconnect', description: 'Reconnect a host', menu: 'reconnect' },
  { command: '/audit', description: 'Show recent audit log entries' },
  { command: '/stop', description: 'Cancel the running task and commands' },
  { command: '/context', description: 'Show the agent context retained for follow-up tasks' },
  { command: '/clear', description: 'Clear the transcript (agent context is kept)' },
  { command: '/reset', description: 'Clear the transcript and the agent context' },
  { command: '/help', description: 'Open the command palette and keys reference' },
  { command: '/quit', description: 'Exit opsh' },
  { command: '/exit', description: 'Exit opsh (alias for /quit)' },
];
