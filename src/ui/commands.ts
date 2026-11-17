import type { UIState } from './state.js';

export interface CommandsHost {
  getSnapshot: () => UIState;
  update: (patch: Partial<UIState>) => void;
  error: (text: string) => void;
  finishCommand: (command: string, start: number) => void;
  runDirect: (raw: string) => Promise<void>;
  applyTarget: (expression: string) => void;
  showHosts: () => void;
  showModels: () => void;
  selectModel: (id: string) => Promise<void>;
  showThemes: () => void;
  showEffort: () => void;
  setEffort: (value: string) => void;
  showApprovalModes: () => void;
  requestApprovalMode: (arg: string) => void;
  showStatus: () => void;
  showContext: () => void;
  toggleSidebar: () => void;
  setSidebarHidden: (hidden: boolean) => void;
  connectCommand: (arg: string) => Promise<void>;
  disconnectCommand: (arg: string) => Promise<void>;
  reconnectCommand: (arg: string) => Promise<void>;
  showAudit: () => Promise<void>;
  cancelTask: () => void;
  resetSession: () => boolean;
  openPalette: () => void;
  requestExit: () => void;
}

/** Route a slash command and fold its output into a single transcript block. */
export async function dispatchSlash(raw: string, host: CommandsHost): Promise<void> {
  const trimmed = raw.trim();
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const command = match?.[1] ? `/${match[1]}` : trimmed;
  const arg = (match?.[2] ?? '').trim();
  const start = host.getSnapshot().transcript.length;
  const autoWrap = !['/run', '/clear', '/reset', '/help', '/themes', '/quit', '/exit'].includes(command);
  try {
    switch (command) {
      case '/run':
        await host.runDirect(arg);
        return;
      case '/target':
        // The status line already shows the target; setting it should not add
        // a transcript block.
        if (arg) host.applyTarget(arg);
        return;
      case '/hosts':
        host.showHosts();
        return;
      case '/model':
        if (!arg || arg === 'list') host.showModels();
        else await host.selectModel(arg);
        return;
      case '/themes':
        host.showThemes();
        return;
      case '/effort':
        if (!arg || arg === 'list') host.showEffort();
        else host.setEffort(arg);
        return;
      case '/policy':
        if (!arg || arg === 'list') host.showApprovalModes();
        else host.requestApprovalMode(arg);
        return;
      case '/status':
        host.showStatus();
        return;
      case '/context':
        host.showContext();
        return;
      case '/sidebar':
        // Visibility is self-evident; no transcript block.
        if (!arg) host.toggleSidebar();
        else if (arg === 'hide' || arg === 'off') host.setSidebarHidden(true);
        else if (arg === 'show' || arg === 'on') host.setSidebarHidden(false);
        else host.error('Usage: /sidebar [hide|show]');
        return;
      case '/connect':
        await host.connectCommand(arg);
        return;
      case '/disconnect':
        await host.disconnectCommand(arg);
        return;
      case '/reconnect':
        await host.reconnectCommand(arg);
        return;
      case '/audit':
        await host.showAudit();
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
