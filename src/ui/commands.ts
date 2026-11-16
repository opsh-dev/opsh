import { formatStatus, statusTone, type Tone } from './format.js';
import type { UIState } from './state.js';

export interface CommandsHost {
  getSnapshot: () => UIState;
  hostCount: () => number;
  allHostsTargeted: () => boolean;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  report: (title: string, text: string, tone?: Tone, footer?: string) => void;
  finishCommand: (command: string, start: number) => void;
  runDirect: (raw: string) => Promise<void>;
  applyTarget: (expression: string) => void;
  showHosts: () => void;
  showModels: () => void;
  selectModel: (id: string) => Promise<void>;
  showEffort: () => void;
  setEffort: (value: string) => void;
  toggleThinking: () => void;
  setThinking: (show: boolean) => void;
  showApprovalModes: () => void;
  requestApprovalMode: (arg: string) => void;
  showStatus: () => void;
  showContext: () => void;
  toggleSidebar: () => void;
  setSidebarHidden: (hidden: boolean) => void;
  connectCommand: (arg: string) => Promise<void>;
  disconnectCommand: (arg: string) => Promise<void>;
  reconnectCommand: (arg: string) => Promise<void>;
  respondApproval: (approved: boolean) => void;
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
  const autoWrap = !['/run', '/clear', '/reset', '/help', '/quit', '/exit'].includes(command);
  try {
    switch (command) {
      case '/run':
        await host.runDirect(arg);
        return;
      case '/target':
        if (!arg) {
          const expression = host.allHostsTargeted() ? 'all' : host.getSnapshot().targetExpression;
          host.notice(
            `Current target: ${expression} (${host.getSnapshot().targetHosts.length}/${host.hostCount()} hosts)`,
          );
          return;
        }
        host.applyTarget(arg);
        return;
      case '/hosts':
        host.showHosts();
        return;
      case '/model':
        if (!arg || arg === 'list') host.showModels();
        else await host.selectModel(arg.startsWith('use ') ? arg.slice(4).trim() : arg);
        return;
      case '/effort':
        if (!arg || arg === 'list') host.showEffort();
        else host.setEffort(arg);
        return;
      case '/thinking':
        if (!arg) host.toggleThinking();
        else if (arg === 'show' || arg === 'on') host.setThinking(true);
        else if (arg === 'hide' || arg === 'off') host.setThinking(false);
        else host.error('Usage: /thinking [show|hide]');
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
      case '/sidebar': {
        const wasHidden = host.getSnapshot().sidebarHidden;
        if (!arg) host.toggleSidebar();
        else if (arg === 'hide' || arg === 'off') host.setSidebarHidden(true);
        else if (arg === 'show' || arg === 'on') host.setSidebarHidden(false);
        else host.error('Usage: /sidebar [hide|show]');
        if (host.getSnapshot().transcript.length === start) {
          const hidden = host.getSnapshot().sidebarHidden;
          host.notice(`Sidebar ${hidden ? 'hidden' : 'shown'}.`, hidden !== wasHidden ? 'success' : 'info');
        }
        return;
      }
      case '/connect':
        await host.connectCommand(arg);
        return;
      case '/disconnect':
        await host.disconnectCommand(arg);
        return;
      case '/reconnect':
        await host.reconnectCommand(arg);
        return;
      case '/plan': {
        const plan = [...host.getSnapshot().transcript].reverse().find((item) => item.kind === 'plan');
        if (plan) {
          host.report('Plan', plan.text, statusTone(plan.status), `Status: ${formatStatus(plan.status)}`);
        } else {
          host.notice('No plan for this session yet.');
        }
        return;
      }
      case '/approve':
        host.respondApproval(true);
        return;
      case '/deny':
        host.respondApproval(false);
        return;
      case '/audit':
        await host.showAudit();
        return;
      case '/stop':
        host.cancelTask();
        return;
      case '/clear':
        host.update({ transcript: [], selection: undefined, inputSelection: undefined });
        host.notice(
          'Transcript cleared. Agent context is unchanged; use /reset to clear both. Audit log and task history files are unaffected.',
          'success',
        );
        host.finishCommand(trimmed, 0);
        return;
      case '/reset':
        if (host.resetSession()) host.finishCommand(trimmed, 0);
        else host.finishCommand(trimmed, start);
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
