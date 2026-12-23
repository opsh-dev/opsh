import type {
  ContextAction,
  ConversationContextSnapshot,
} from '../../schema/session.js';
import { terminalSafeDeep } from '../../util/terminalText.js';
import type { ToolItem } from '../transcript/blocks.js';
import type { AgentTurnState, TranscriptItem } from '../transcript/types.js';

type UserItem = Extract<TranscriptItem, { kind: 'user' }>;
type HostOutputItem = Extract<TranscriptItem, { kind: 'host-output' }>;

export interface SessionHistory {
  items: TranscriptItem[];
  turns: Record<string, AgentTurnState>;
}

function timestamp(value: string, fallback: number): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

interface ParsedOutcome {
  host: string;
  status: HostOutputItem['status'];
  exitCode: number | null;
}

function hostStatus(value: string): HostOutputItem['status'] {
  if (value === 'ok' || value === 'failed' || value === 'timeout' || value === 'skipped' || value === 'blocked') {
    return value;
  }
  if (value === 'running') return 'running';
  return 'failed';
}

function parseOutcome(value: string): ParsedOutcome | undefined {
  const match = /^([^:]+):\s*(.*)$/.exec(value.trim());
  if (!match) return undefined;
  const host = match[1]!.trim();
  const detail = match[2]!;
  const status: HostOutputItem['status'] = detail.startsWith('ok')
    ? 'ok'
    : detail.startsWith('timeout')
      ? 'timeout'
      : detail.startsWith('skipped')
        ? 'skipped'
        : detail.startsWith('blocked')
          ? 'blocked'
          : 'failed';
  const exit = /\bexit (-?\d+)/.exec(detail);
  return { host, status, exitCode: exit ? Number(exit[1]) : null };
}

/** Split clipped action output back into its `[host]` sections when present. */
function outputByHost(output: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!output?.trim()) return result;
  const sections = output.split(/\n\n(?=\[)/);
  for (const section of sections) {
    const match = /^\[([^\]]+)\]\n?([\s\S]*)$/.exec(section);
    if (match) result.set(match[1]!.trim(), match[2] ?? '');
    else if (result.size === 0) result.set('', section);
  }
  return result;
}

function toolState(action: ContextAction): ToolItem['state'] {
  if (action.ok !== undefined) return action.ok ? 'ok' : 'failed';
  const results = action.results ?? [];
  if (results.length === 0) return undefined;
  if (results.some((entry) => hostStatus(entry.status) === 'running')) return 'running';
  if (
    results.some((entry) => {
      const status = hostStatus(entry.status);
      return status === 'failed' || status === 'timeout' || status === 'blocked';
    })
  ) {
    return 'failed';
  }
  return 'ok';
}

function actionItems(
  action: ContextAction,
  turnId: string,
  at: number,
  nextId: () => string,
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const outcomes = action.outcomes
    .map(parseOutcome)
    .filter((entry): entry is ParsedOutcome => entry !== undefined);
  const results = action.results ?? [];
  const hostNames = results.length > 0
    ? results.map((entry) => entry.host)
    : outcomes.map((entry) => entry.host);
  const hosts = [...new Set([...(action.hosts ?? []), ...hostNames])];
  const command = action.command ?? action.tool;
  const state = toolState(action);
  const tool: ToolItem = {
    id: nextId(),
    kind: 'tool',
    text: action.label ?? action.command ?? action.summary,
    at,
    tool: action.tool,
    ...(action.risk ? { risk: action.risk } : {}),
    ...(action.detail ? { detail: action.detail } : {}),
    ...(state ? { state } : {}),
    ...(action.ok !== undefined ? { ok: action.ok } : {}),
    ...(hosts.length > 0 ? { hosts } : {}),
    turnId,
  };
  items.push(tool);
  if (state === 'failed' && results.length === 0) {
    const firstLine = action.summary.split('\n')[0]?.trim() ?? '';
    const detail = firstLine.length > 240 ? `${firstLine.slice(0, 239)}…` : firstLine;
    items.push({
      id: nextId(),
      kind: 'notice',
      text: `${action.tool}: ${detail}`,
      at,
      tone: 'warn',
      turnId,
    });
  }

  if (results.length > 0) {
    for (const result of results) {
      items.push({
        id: nextId(),
        kind: 'host-output',
        at,
        host: result.host,
        command,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        status: hostStatus(result.status),
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        collapsed: false,
        toolId: tool.id,
        turnId,
        ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.diff ? { diff: result.diff } : {}),
      });
    }
    return items;
  }

  const outputs = outputByHost(action.output);
  if (outcomes.length === 0 && action.output?.trim()) {
    const only = [...outputs.values()][0] ?? action.output;
    items.push({
      id: nextId(),
      kind: 'host-output',
      at,
      host: 'remote',
      command,
      stdout: only,
      stderr: '',
      status: 'ok',
      exitCode: null,
      durationMs: 0,
      collapsed: false,
      toolId: tool.id,
      turnId,
    });
    return items;
  }

  for (const outcome of outcomes) {
    items.push({
      id: nextId(),
      kind: 'host-output',
      at,
      host: outcome.host,
      command,
      stdout: outputs.get(outcome.host) ?? (outcomes.length === 1 ? action.output ?? '' : ''),
      stderr: '',
      status: outcome.status,
      exitCode: outcome.exitCode,
      durationMs: 0,
      collapsed: false,
      toolId: tool.id,
      turnId,
    });
  }
  return items;
}

/**
 * Rebuild a readable transcript from the durable conversation context. The
 * original host output stays in task history; the session keeps the prompts,
 * plans, actions, reasoning, and turn summaries the model already uses.
 */
export function buildSessionHistory(
  stored: ConversationContextSnapshot,
  nextId: () => string,
): SessionHistory {
  // Saved turns hold model text and bounded host output; display them terminal-safe.
  const context = terminalSafeDeep(stored);
  const items: TranscriptItem[] = [];
  const turns: Record<string, AgentTurnState> = {};
  const base = Date.now();
  let offset = 0;

  if (context.summary.trim()) {
    items.push({
      id: nextId(),
      kind: 'report',
      title: 'Earlier context',
      text: context.summary.trim(),
      at: base,
    });
  }

  for (const turn of context.turns) {
    const at = timestamp(turn.at, base + offset++);
    const user: UserItem = {
      id: nextId(),
      kind: 'user',
      text: turn.prompt,
      at,
      ...(turn.id ? { sessionTurnId: turn.id } : {}),
      ...(turn.mentions && turn.mentions.length > 0 ? { mentions: turn.mentions } : {}),
      ...(turn.mode ? { mode: turn.mode } : {}),
    };
    items.push(user);
    const turnId = user.id;
    const startedAt = timestamp(turn.startedAt ?? turn.at, at);
    const state: AgentTurnState = {
      id: turnId,
      expanded: false,
      startedAt,
      finishedAt: at,
      ...(turn.waitedMs ? { waitedMs: turn.waitedMs } : {}),
    };
    turns[turnId] = state;

    let planPushed = false;
    const pushPlan = (): void => {
      if (planPushed || !turn.plan?.trim()) return;
      planPushed = true;
      items.push({
        id: nextId(),
        kind: 'plan',
        text: turn.plan,
        status: turn.planStatus ?? 'proposed',
        at,
        turnId,
      });
    };

    const usedActions = new Set<number>();
    const steps = turn.steps ?? [];
    if (steps.length > 0) {
      for (const step of steps) {
        if (step.kind === 'thinking') {
          items.push({
            id: nextId(),
            kind: 'thinking',
            text: step.text,
            at,
            turnId,
            ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
          });
        } else if (step.kind === 'assistant') {
          items.push({
            id: nextId(),
            kind: 'assistant',
            text: step.text,
            at,
            turnId,
          });
        } else {
          pushPlan();
          const action = turn.actions[step.action];
          if (!action || usedActions.has(step.action)) continue;
          usedActions.add(step.action);
          items.push(...actionItems(action, turnId, at, nextId));
        }
      }
    } else if (turn.thinking?.trim()) {
      // Sessions written before activity steps stored one reasoning block.
      items.push({
        id: nextId(),
        kind: 'thinking',
        text: turn.thinking.trim(),
        at,
        turnId,
      });
    }

    pushPlan();
    for (let index = 0; index < turn.actions.length; index++) {
      if (usedActions.has(index)) continue;
      const action = turn.actions[index]!;
      items.push(...actionItems(action, turnId, at, nextId));
    }

    items.push({
      id: nextId(),
      kind: 'summary',
      text: turn.summary,
      status: turn.status === 'running' ? 'cancelled' : turn.status,
      at,
      turnId,
    });
  }

  return { items, turns };
}
