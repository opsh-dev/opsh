import { PALETTE_COMMANDS } from '../menu/palette.js';
import type { MenuKind } from '../menu/types.js';
import type { UIState } from '../state.js';

export interface CommandsHost {
  getSnapshot: () => UIState;
  update: (patch: Partial<UIState>) => void;
  error: (text: string) => void;
  finishCommand: (command: string, start: number) => void;
  showStatus: () => void;
  showContext: () => Promise<void> | void;
  reloadContext: () => Promise<void> | void;
  upgrade: () => Promise<void>;
  runBtw: (question: string) => Promise<void>;
  toggleSidebar: () => void;
  showAudit: () => Promise<void>;
  cancelTask: () => void;
  clearSession: () => boolean;
  newSession: () => void | Promise<void>;
  forkSession: () => Promise<boolean>;
  requestExit: () => void;
  openMenu: (kind: MenuKind) => void;
}

/** Commands whose report output is folded into one transcript block. */
const REPORT_COMMANDS = new Set(['/status', '/audit', '/context']);

/** Route a slash command and fold its output into a single transcript block. */
export async function dispatchSlash(raw: string, host: CommandsHost): Promise<void> {
  const trimmed = raw.trim();
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const command = match?.[1] ? `/${match[1]}` : trimmed;
  const arg = (match?.[2] ?? '').trim();
  const start = host.getSnapshot().transcript.length;
  const autoWrap = REPORT_COMMANDS.has(command);
  try {
    if (command === '/btw') {
      await host.runBtw(arg);
      return;
    }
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
      host.openMenu(spec.menu);
      return;
    }
    switch (command) {
      case '/status':
        host.showStatus();
        return;
      case '/upgrade':
        await host.upgrade();
        return;
      case '/sidebar':
        // Visibility is self-evident; no transcript block.
        host.toggleSidebar();
        return;
      case '/audit':
        await host.showAudit();
        return;
      case '/context':
        await host.showContext();
        return;
      case '/reload':
        await host.reloadContext();
        return;
      case '/stop':
        host.cancelTask();
        return;
      case '/clear':
        host.clearSession();
        return;
      case '/new':
        await host.newSession();
        return;
      case '/fork':
        await host.forkSession();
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
