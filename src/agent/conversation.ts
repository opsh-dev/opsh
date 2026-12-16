import type { LLMMessage } from '../llm/types.js';
import type { Redactor } from '../safety/redaction.js';
import type { TaskRecord } from '../core/types.js';
import type { ApprovalMode } from '../config/types.js';
import {
  branchTurns,
  MAX_TURNS,
  newTurnId,
  type ContextTurn,
  type ConversationContextSnapshot,
  type ContextView,
} from '../schema/session.js';
import { estimateMessagesChars } from './compaction.js';
import {
  boundSummaryTail,
  clipText,
  CONTEXT_CHAR_BUDGET,
  MAX_ACTIONS,
} from './contextBudget.js';
import { contextTurnFromTask } from './turnProjection.js';

function assistantText(turn: ContextTurn): string {
  const sections = [turn.summary];
  if (turn.plan) {
    sections.push(`Plan${turn.planStatus ? ` (${turn.planStatus})` : ''}:\n${turn.plan}`);
  }
  if (turn.actions.length > 0) {
    sections.push(
      `Actions:\n${turn.actions
        .slice(-MAX_ACTIONS)
        .map((action) => {
          const lines = [`- ${action.tool}: ${action.summary}`];
          if (action.outcomes.length > 0) lines.push(`  ${action.outcomes.join('; ')}`);
          if (action.output) lines.push(`  output:\n${action.output}`);
          return lines.join('\n');
        })
        .join('\n')}`,
    );
  }
  return clipText(sections.join('\n\n'), CONTEXT_CHAR_BUDGET);
}

function turnMessages(turn: ContextTurn): LLMMessage[] {
  return [
    { role: 'user', content: [{ type: 'text', text: turn.prompt }] },
    { role: 'assistant', content: [{ type: 'text', text: assistantText(turn) }] },
  ];
}

function condenseTurn(turn: ContextTurn): string {
  const prompt = turn.prompt.replace(/\s+/g, ' ').trim();
  const summary = turn.summary.replace(/\s+/g, ' ').trim();
  return `- ${prompt} → ${summary}`;
}

function estimateChars(messages: LLMMessage[]): number {
  return estimateMessagesChars(messages);
}

/** Use the faithful turn history when present, otherwise the legacy projection. */
function messagesForTurn(turn: ContextTurn): LLMMessage[] {
  return turn.messages && turn.messages.length > 0 ? turn.messages : turnMessages(turn);
}

/**
 * Cross-task memory. It keeps recent task turns raw and condenses older turns
 * into a bounded rolling summary. The model request gets the summary plus as
 * many recent turns as fit a fixed character budget.
 */
export class ConversationContext {
  private turns: ContextTurn[] = [];
  private summary = '';
  private leafId?: string;

  record(
    task: TaskRecord,
    redactor: Redactor,
    mode?: ApprovalMode,
    messages?: readonly LLMMessage[],
  ): void {
    const turn = contextTurnFromTask(task, redactor, mode, messages);
    if (!turn.summary.trim()) {
      turn.summary = redactor.redact(`Task ended with status ${task.status}.`);
    }
    const previous = this.leafId ?? this.turns.at(-1)?.id;
    if (turn.parentId === undefined) turn.parentId = previous ?? null;
    this.turns.push(turn);
    this.leafId = turn.id;
    while (this.turns.length > MAX_TURNS) {
      const removed = this.turns.shift();
      if (removed) this.appendSummary(condenseTurn(removed));
    }
  }

  messages(): LLMMessage[] {
    const branch = this.branch();
    const selected: ContextTurn[] = [];
    let used = 0;
    for (let index = branch.length - 1; index >= 0; index--) {
      const turn = branch[index]!;
      const size = estimateChars(messagesForTurn(turn));
      if (selected.length > 0 && used + size > CONTEXT_CHAR_BUDGET) break;
      selected.unshift(turn);
      used += size;
      if (used >= CONTEXT_CHAR_BUDGET) break;
    }

    const older = branch.slice(0, branch.length - selected.length);
    const summary = [
      this.summary,
      ...older.map(condenseTurn),
    ]
      .filter((part) => part.trim())
      .join('\n');
    const boundedSummary = summary ? boundSummaryTail(summary) : '';
    const messages: LLMMessage[] = [];
    if (boundedSummary) {
      messages.push({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Context from earlier tasks:\n${boundedSummary}`,
          },
        ],
      });
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: 'Earlier context noted. Continue with the next request.' }],
      });
    }
    for (const turn of selected) messages.push(...messagesForTurn(turn));
    return messages;
  }

  view(): ContextView {
    const messages = this.messages();
    return {
      summary: this.summary,
      turns: structuredClone(this.branch()),
      messages,
      estimatedTokens: Math.ceil(estimateChars(messages) / 4),
      ...(this.leafId ? { leafId: this.leafId } : {}),
    };
  }

  /** A serializable copy for the session store. */
  snapshot(): ConversationContextSnapshot {
    return {
      summary: this.summary,
      turns: structuredClone(this.turns),
      ...(this.leafId ? { leafId: this.leafId } : {}),
    };
  }

  /**
   * Restore a validated snapshot. Apply the same caps as live recording so a
   * hand-edited or older session cannot bypass the context budget.
   */
  restore(snapshot: ConversationContextSnapshot): void {
    let parentId: string | null = null;
    this.turns = snapshot.turns.slice(-MAX_TURNS).map((turn) => {
      const restored = structuredClone(turn);
      restored.id ??= newTurnId();
      if (restored.parentId === undefined) restored.parentId = parentId;
      parentId = restored.id;
      // A persisted in-progress turn was interrupted by the restart.
      if (restored.status === 'running') restored.status = 'cancelled';
      return restored;
    });
    this.summary = boundSummaryTail(snapshot.summary);
    const requested = snapshot.leafId;
    this.leafId =
      requested && this.turns.some((turn) => turn.id === requested)
        ? requested
        : this.turns.at(-1)?.id;
  }

  /** Active branch from the root to the selected leaf. */
  private branch(): ContextTurn[] {
    return branchTurns(this.turns, this.leafId);
  }

  clear(): void {
    this.turns = [];
    this.summary = '';
    this.leafId = undefined;
  }

  private appendSummary(line: string): void {
    const next = [this.summary, line].filter(Boolean).join('\n');
    this.summary = boundSummaryTail(next);
  }
}
