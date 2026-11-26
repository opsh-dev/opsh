import type { ConversationContextSnapshot } from '../agent/context.js';
import type { TranscriptItem } from './transcript/types.js';

type UserItem = Extract<TranscriptItem, { kind: 'user' }>;

function timestamp(value: string, fallback: number): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Rebuild a readable transcript from the durable conversation context. The
 * original host output stays in task history; the session keeps the prompts,
 * plans, actions, and turn summaries the model already uses for continuity.
 */
export function buildSessionHistory(
  context: ConversationContextSnapshot,
  nextId: () => string,
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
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
      ...(turn.mode ? { mode: turn.mode } : {}),
    };
    items.push(user);
    const turnId = user.id;

    if (turn.plan?.trim()) {
      items.push({
        id: nextId(),
        kind: 'plan',
        text: turn.plan,
        status: turn.planStatus ?? 'proposed',
        at,
        turnId,
      });
    }

    if (turn.actions.length > 0) {
      const text = turn.actions
        .map((action) => {
          const outcomes = action.outcomes.length > 0 ? `\n${action.outcomes.join('\n')}` : '';
          return `${action.tool}: ${action.summary}${outcomes}`;
        })
        .join('\n');
      items.push({ id: nextId(), kind: 'notice', text, at, turnId });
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

  return items;
}
