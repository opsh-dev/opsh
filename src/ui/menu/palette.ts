import type { MenuKind } from './types.js';

export interface CommandSpec {
  command: string;
  description: string;
  /** Menu opened by the command. */
  menu?: MenuKind;
}

/**
 * Single source of truth for slash commands. The prompt suggestions, command
 * palette, and dispatcher all read this list.
 */
export const PALETTE_COMMANDS: readonly CommandSpec[] = [
  { command: '/target', description: 'Choose target hosts', menu: 'target' },
  { command: '/run', description: 'Run a command without the LLM', menu: 'run' },
  { command: '/btw', description: 'Ask a side question about this session' },
  { command: '/runbooks', description: 'Run a saved procedure', menu: 'runbook' },
  { command: '/models', description: 'Choose a model or provider', menu: 'model' },
  { command: '/themes', description: 'Choose a color theme', menu: 'theme' },
  { command: '/effort', description: 'Choose the reasoning effort', menu: 'effort' },
  { command: '/policy', description: 'Choose the approval mode', menu: 'policy' },
  { command: '/status', description: 'Show session status and usage' },
  { command: '/upgrade', description: 'Check for and install the latest release' },
  { command: '/sidebar', description: 'Show or hide the sidebar' },
  { command: '/hosts', description: 'Manage hosts and groups', menu: 'hosts' },
  { command: '/mcp', description: 'Show MCP servers and tools', menu: 'mcp' },
  { command: '/packages', description: 'Show loaded opsh packages', menu: 'packages' },
  { command: '/audit', description: 'Show recent audit entries' },
  { command: '/stop', description: 'Cancel the running task' },
  { command: '/context', description: 'Show the retained agent context and sources' },
  { command: '/reload', description: 'Reload AGENTS.md, skills, and MCP tools' },
  { command: '/sessions', description: 'Resume a session', menu: 'sessions' },
  { command: '/tree', description: 'Switch to another turn in this session', menu: 'tree' },
  { command: '/label', description: 'Label the current branch or turn', menu: 'label-turn' },
  { command: '/fork', description: 'Fork the current branch into a new session' },
  { command: '/new', description: 'Start a new session' },
  { command: '/clear', description: 'Clear transcript and context' },
  { command: '/help', description: 'Show commands and keys', menu: 'palette' },
  { command: '/quit', description: 'Exit opsh' },
  { command: '/exit', description: 'Exit opsh' },
];
