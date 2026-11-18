import { PALETTE_COMMANDS } from './palette.js';
import type { CommandMenuKind, UIState } from './state.js';

export interface CommandsHost {
  getSnapshot: () => UIState;
  update: (patch: Partial<UIState>) => void;
  error: (text: string) => void;
  finishCommand: (command: string, start: number) => void;
  showHosts: () => void;
  showThemes: () => void;
  showStatus: () => void;
  showContext: () => void;
  toggleSidebar: () => void;
  showAudit: () => Promise<void>;
  cancelTask: () => void;
  resetSession: () => boolean;
  openPalette: () => void;
  requestExit: () => void;
  openCommandMenu: (kind: CommandMenuKind) => void;
}

/** Commands whose report output is folded into one transcript block. */
const REPORT_COMMANDS = new Set(['/status', '/hosts', '/audit', '/context']);

/** Route a slash command and fold its output into a single transcript block. */
export async function dispatchSlash(raw: string, host: CommandsHost): Promise<void> {
  const trimmed = raw.trim();
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const command = match?.[1] ? `/${match[1]}` : trimmed;
  const arg = (match?.[2] ?? '').trim();
  const start = host.getSnapshot().transcript.length;
  const autoWrap = REPORT_COMMANDS.has(command);
  try {
    if (arg) {
      // Commands are menus now. Keeping the old `/cmd value` form would leave
      // two interaction models and two sources of truth for each parameter.
      host.error(`${command} does not take arguments. Run ${command} and choose from the menu.`);
      return;
    }
    const spec = PALETTE_COMMANDS.find((entry) => entry.command === command);
    if (!spec) {
      host.error(`Unknown command ${command}. Use /help.`);
      return;
    }
    if (spec.menu) {
      host.openCommandMenu(spec.menu);
      return;
    }
    switch (command) {
      case '/themes':
        host.showThemes();
        return;
      case '/status':
        host.showStatus();
        return;
      case '/sidebar':
        // Visibility is self-evident; no transcript block.
        host.toggleSidebar();
        return;
      case '/hosts':
        host.showHosts();
        return;
      case '/audit':
        await host.showAudit();
        return;
      case '/context':
        host.showContext();
        return;
      case '/stop':
        host.cancelTask();
        return;
      case '/clear':
        host.update({ transcript: [], turns: {}, activeTurnId: undefined });
        return;
      case '/reset':
        host.resetSession();
        return;
      case '/help':
        host.openPalette();
        return;
      case '/quit':
      case '/exit':
        host.requestExit();
        return;
      default:
        host.error(`Unknown command ${command}. Use /help.`);
    }
  } catch (error) {
    host.error((error as Error).message);
  } finally {
    if (autoWrap) host.finishCommand(trimmed, start);
  }
}
