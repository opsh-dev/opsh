import type { LLMMessage } from '../llm/types.js';
import type { Redactor } from '../safety/redaction.js';
import type { CommandResult, TaskRecord } from '../core/types.js';
import type { ApprovalMode } from '../config/types.js';

/** Approximately 12k tokens, leaving room for the new prompt and the response. */
const CONTEXT_CHAR_BUDGET = 48_000;
const SUMMARY_CHAR_LIMIT = 8_000;
const MAX_TURNS = 20;
const MAX_ACTIONS = 12;
const ACTION_OUTPUT_CHARS = 600;

interface ToolResultLike {
  tool?: string;
  ok?: boolean;
  summary?: string;
  results?: Array<{
    host: string;
    status: string;
    exitCode: number | null;
    stdout?: string;
    stderr?: string;
    skippedReason?: string;
    error?: string;
  }>;
}

export interface ContextAction {
  tool: string;
  summary: string;
  outcomes: string[];
  output?: string;
}

export interface ContextTurn {
  prompt: string;
  /** Approval mode active when the prompt was sent. */
  mode?: ApprovalMode;
  plan?: string;
  planStatus?: string;
  summary: string;
  status: TaskRecord['status'];
  actions: ContextAction[];
  at: string;
}

export interface ContextView {
  summary: string;
  turns: ContextTurn[];
  messages: LLMMessage[];
  estimatedTokens: number;
}

export interface ConversationContextSnapshot {
  summary: string;
  turns: ContextTurn[];
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1))}…`;
}

function outcomeOf(result: NonNullable<ToolResultLike['results']>[number]): string {
  const exit = result.exitCode === null ? '' : ` exit ${result.exitCode}`;
  const note = result.skippedReason ?? result.error;
  return `${result.host}: ${result.status}${exit}${note ? ` (${note})` : ''}`;
}

function resultOutput(result: ToolResultLike): string | undefined {
  const parts: string[] = [];
  for (const host of result.results ?? []) {
    const output = [host.stdout, host.stderr ? `stderr:\n${host.stderr}` : '']
      .filter(Boolean)
      .join('\n');
    if (output.trim()) parts.push(`[${host.host}]\n${output}`);
  }
  return parts.length > 0 ? clip(parts.join('\n\n'), ACTION_OUTPUT_CHARS) : undefined;
}

function actionFromToolCall(call: TaskRecord['toolCalls'][number]): ContextAction {
  const result = call.result as ToolResultLike | undefined;
  if (!result || typeof result !== 'object') {
    const fallback = call.error ? clip(call.error, ACTION_OUTPUT_CHARS) : 'No result recorded.';
    return { tool: call.name, summary: fallback, outcomes: [] };
  }
  return {
    tool: result.tool ?? call.name,
    summary: result.summary ?? (result.ok === false ? 'Tool failed.' : 'Tool completed.'),
    outcomes: (result.results ?? []).map(outcomeOf),
    ...(resultOutput(result) ? { output: resultOutput(result) } : {}),
  };
}

function actionFromCommand(result: CommandResult): ContextAction {
  const outcome = result.skipped
    ? `${result.host}: skipped${result.skipReason ? ` (${result.skipReason})` : ''}`
    : `${result.host}: ${result.timedOut ? 'timeout' : result.exitCode === 0 ? 'ok' : 'failed'}${
        result.exitCode === null ? '' : ` exit ${result.exitCode}`
      }${result.error ? ` (${result.error})` : ''}`;
  const output = [result.stdout, result.stderr ? `stderr:\n${result.stderr}` : '']
    .filter(Boolean)
    .join('\n');
  return {
    tool: 'run_command',
    summary: result.command,
    outcomes: [outcome],
    ...(output.trim() ? { output: clip(`[${result.host}]\n${output}`, ACTION_OUTPUT_CHARS) } : {}),
  };
}

function buildActions(task: TaskRecord): ContextAction[] {
  // The plan and final summary are already carried separately. Keep the
  // operational calls whose results matter for follow-up work.
  const hidden = new Set(['propose_plan', 'summarize', 'ask_user']);
  const operational = task.toolCalls.filter((call) => !hidden.has(call.name));
  const actions =
    operational.length > 0
      ? operational.map(actionFromToolCall)
      : task.toolCalls.length === 0
        ? task.commandResults.map(actionFromCommand)
        : [];
  return actions.slice(-MAX_ACTIONS);
}

function assistantText(turn: ContextTurn): string {
  const sections = [turn.summary];
  if (turn.plan) {
    sections.push(`Plan${turn.planStatus ? ` (${turn.planStatus})` : ''}:\n${turn.plan}`);
  }
  if (turn.actions.length > 0) {
    sections.push(
      `Actions:\n${turn.actions
        .map((action) => {
          const lines = [`- ${action.tool}: ${action.summary}`];
          if (action.outcomes.length > 0) lines.push(`  ${action.outcomes.join('; ')}`);
          if (action.output) lines.push(`  output:\n${action.output}`);
          return lines.join('\n');
        })
        .join('\n')}`,
    );
  }
  return clip(sections.join('\n\n'), CONTEXT_CHAR_BUDGET);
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
  return messages.reduce(
    (total, message) =>
      total +
      message.content.reduce((sum, block) => {
        if (block.type === 'text') return sum + block.text.length;
        if (block.type === 'thinking') return sum + block.thinking.length;
        return sum;
      }, 0),
    0,
  );
}

/**
 * Cross-task memory. It keeps recent task turns raw and condenses older turns
 * into a bounded rolling summary. The model request gets the summary plus as
 * many recent turns as fit a fixed character budget.
 */
export class ConversationContext {
  private turns: ContextTurn[] = [];
  private summary = '';

  record(task: TaskRecord, redactor: Redactor, mode?: ApprovalMode): void {
    const turn: ContextTurn = {
      prompt: redactor.redact(task.prompt),
      ...(mode ? { mode } : {}),
      ...(task.plan
        ? {
            plan: redactor.redact(task.plan.text),
            planStatus: task.plan.status,
          }
        : {}),
      summary: redactor.redact(task.summary ?? `Task ended with status ${task.status}.`),
      status: task.status,
      actions: buildActions(task).map((action) => ({
        ...action,
        summary: redactor.redact(action.summary),
        outcomes: action.outcomes.map((outcome) => redactor.redact(outcome)),
        ...(action.output ? { output: redactor.redact(action.output) } : {}),
      })),
      at: task.endedAt ?? new Date().toISOString(),
    };
    this.turns.push(turn);
    while (this.turns.length > MAX_TURNS) {
      const removed = this.turns.shift();
      if (removed) this.appendSummary(condenseTurn(removed));
    }
  }

  messages(): LLMMessage[] {
    const selected: ContextTurn[] = [];
    let used = 0;
    for (let index = this.turns.length - 1; index >= 0; index--) {
      const turn = this.turns[index]!;
      const size = estimateChars(turnMessages(turn));
      if (selected.length > 0 && used + size > CONTEXT_CHAR_BUDGET) break;
      selected.unshift(turn);
      used += size;
      if (used >= CONTEXT_CHAR_BUDGET) break;
    }

    const older = this.turns.slice(0, this.turns.length - selected.length);
    const summary = [
      this.summary,
      ...older.map(condenseTurn),
    ]
      .filter((part) => part.trim())
      .join('\n');
    const boundedSummary = summary
      ? summary.length > SUMMARY_CHAR_LIMIT
        ? summary.slice(-SUMMARY_CHAR_LIMIT)
        : summary
      : '';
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
    for (const turn of selected) messages.push(...turnMessages(turn));
    return messages;
  }

  view(): ContextView {
    const messages = this.messages();
    return {
      summary: this.summary,
      turns: structuredClone(this.turns),
      messages,
      estimatedTokens: Math.ceil(estimateChars(messages) / 4),
    };
  }

  /** A serializable copy for the session store. */
  snapshot(): ConversationContextSnapshot {
    return {
      summary: this.summary,
      turns: structuredClone(this.turns),
    };
  }

  /**
   * Restore a validated snapshot. Apply the same caps as live recording so a
   * hand-edited or older session cannot bypass the context budget.
   */
  restore(snapshot: ConversationContextSnapshot): void {
    this.turns = snapshot.turns.slice(-MAX_TURNS).map((turn) => ({
      ...structuredClone(turn),
      // A persisted in-progress turn was interrupted by the restart.
      status: turn.status === 'running' ? 'cancelled' : turn.status,
    }));
    this.summary =
      snapshot.summary.length > SUMMARY_CHAR_LIMIT
        ? snapshot.summary.slice(-SUMMARY_CHAR_LIMIT)
        : snapshot.summary;
  }

  clear(): void {
    this.turns = [];
    this.summary = '';
  }

  private appendSummary(line: string): void {
    const next = [this.summary, line].filter(Boolean).join('\n');
    this.summary =
      next.length > SUMMARY_CHAR_LIMIT ? next.slice(-SUMMARY_CHAR_LIMIT) : next;
  }
}
