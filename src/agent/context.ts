import { randomBytes } from 'node:crypto';
import type { LLMContentBlock, LLMMessage } from '../llm/types.js';
import type { Redactor } from '../safety/redaction.js';
import type { CommandResult, PromptMention, TaskRecord } from '../core/types.js';
import type { ApprovalMode, RiskLevel } from '../config/types.js';
import { compactMessages, estimateMessagesChars } from './compaction.js';

/** Approximately 12k tokens, leaving room for the new prompt and the response. */
const CONTEXT_CHAR_BUDGET = 48_000;
const SUMMARY_CHAR_LIMIT = 8_000;
const MAX_TURNS = 100;
/** Actions included in the compact model-facing turn summary. */
const MAX_ACTIONS = 12;
/** Actions and steps kept for restoring the visible transcript; matches the session schema. */
const MAX_STORED_ACTIONS = 200;
const MAX_STORED_STEPS = 200;
const ACTION_OUTPUT_CHARS = 600;
/** Bound one task's model-facing history; older output is shortened first. */
const TURN_MESSAGE_BUDGET = 60_000;
/** Keep the transcript view close to the live one; the session schema allows this per result. */
const DISPLAY_OUTPUT_CHARS = 65_536;

/** Stable id for a restored or legacy turn that predates ids. */
export function newTurnId(): string {
  return `turn_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

interface ToolResultLike {
  tool?: string;
  ok?: boolean;
  summary?: string;
  risk?: string;
  detail?: string;
  hosts?: string[];
  results?: Array<{
    host: string;
    status: string;
    exitCode: number | null;
    durationMs?: number;
    stdout?: string;
    stderr?: string;
    skippedReason?: string;
    error?: string;
    diff?: string;
    outputId?: string;
    runId?: string;
    background?: boolean;
    truncated?: boolean;
    originalBytes?: number;
  }>;
}

export interface ContextHostResult {
  host: string;
  status: string;
  exitCode: number | null;
  durationMs: number;
  stdout?: string;
  stderr?: string;
  skippedReason?: string;
  error?: string;
  diff?: string;
  outputId?: string;
  runId?: string;
  background?: boolean;
  truncated?: boolean;
  originalBytes?: number;
}

export interface ContextAction {
  /** Tool-call id when the action came from a model tool call. */
  id?: string;
  tool: string;
  summary: string;
  /** Tool-start summary from the live transcript, for exact restoration. */
  label?: string;
  /** Structured risk and detail for rendering without parsing the summary. */
  risk?: RiskLevel;
  detail?: string;
  /** Target/local hosts from the call even when no per-host result exists. */
  hosts?: string[];
  /** Tool result status when the tool has no per-host result. */
  ok?: boolean;
  /** Actual shell command, when the action is a command. */
  command?: string;
  outcomes: string[];
  output?: string;
  /** Structured per-host results for exact transcript restoration. */
  results?: ContextHostResult[];
}

export type ContextStep =
  | { kind: 'thinking'; text: string; durationMs?: number }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; action: number };

export interface ContextTurn {
  /** Stable turn id; also the parent key for a future session tree. */
  id?: string;
  /** Previous turn id, or null at the root. */
  parentId?: string | null;
  /** Operator-provided label for this turn/branch. */
  label?: string;
  prompt: string;
  /** Workspace files and folders referenced by the prompt. */
  mentions?: PromptMention[];
  /** Approval mode active when the prompt was sent. */
  mode?: ApprovalMode;
  /** Target set active when the prompt was sent. */
  targetExpression?: string;
  targetHosts?: string[];
  /** Chronological reasoning, narrative, and tool steps. */
  steps?: ContextStep[];
  /** Legacy single reasoning block from earlier session files. */
  thinking?: string;
  plan?: string;
  planStatus?: string;
  summary: string;
  status: TaskRecord['status'];
  actions: ContextAction[];
  /**
   * The redacted model-facing messages exchanged in this turn. When present,
   * cross-task context is rebuilt from these instead of the clipped action
   * summary. Thinking blocks are deliberately not persisted.
   */
  messages?: LLMMessage[];
  /** Task start time, used to restore the turn duration. */
  startedAt?: string;
  at: string;
}

/**
 * Return the root-to-leaf path for a turn id. A missing or unknown leaf falls
 * back to the flat history so v1 sessions and partially pruned logs still load.
 */
export function branchTurns(
  turns: readonly ContextTurn[],
  leafId?: string,
): ContextTurn[] {
  if (!leafId || turns.length === 0) return [...turns];
  const byId = new Map<string, ContextTurn>();
  for (const turn of turns) if (turn.id) byId.set(turn.id, turn);
  if (!byId.has(leafId)) return [...turns];
  const path: ContextTurn[] = [];
  const seen = new Set<string>();
  let current = byId.get(leafId);
  while (current && current.id && !seen.has(current.id)) {
    seen.add(current.id);
    path.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path.reverse();
}

export interface ContextView {
  summary: string;
  turns: ContextTurn[];
  messages: LLMMessage[];
  estimatedTokens: number;
  leafId?: string;
}

export interface ConversationContextSnapshot {
  summary: string;
  turns: ContextTurn[];
  /** Active turn in the session tree; missing on legacy linear sessions. */
  leafId?: string;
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

/** Best-effort tool-start label for task files saved before labels were kept. */
function startLabel(name: string, input: Record<string, unknown> | undefined): string | undefined {
  const text = (key: string): string =>
    typeof input?.[key] === 'string' ? (input[key] as string).trim() : '';
  switch (name) {
    case 'read_file':
      return text('path') ? `read ${text('path')}` : undefined;
    case 'list_files':
      return text('path') || '.';
    case 'glob':
    case 'grep': {
      const pattern = text('pattern');
      if (!pattern) return undefined;
      const path = text('path');
      return `${pattern}${path ? ` in ${path}` : ''}`;
    }
    case 'run_command':
      return text('command') || undefined;
    case 'write_file':
      return text('path') ? `write ${text('path')}` : undefined;
    case 'edit_file':
      return text('path') ? `edit ${text('path')}` : undefined;
    case 'multi_edit':
      return text('path') ? `multi-edit ${text('path')}` : undefined;
    case 'delete_file':
    case 'mkdir':
      return text('path') || undefined;
    case 'move_file':
      return text('from') && text('to') ? `${text('from')} -> ${text('to')}` : undefined;
    case 'webfetch':
      return text('url') || undefined;
    default:
      return undefined;
  }
}

function actionFromToolCall(call: TaskRecord['toolCalls'][number]): ContextAction {
  const result = call.result as ToolResultLike | undefined;
  const input = call.input as Record<string, unknown> | undefined;
  const command =
    call.name === 'run_command' && typeof input?.command === 'string'
      ? clip(input.command.trim(), 500)
      : undefined;
  const label = startLabel(call.name, input);
  if (!result || typeof result !== 'object') {
    const fallback = call.error ? clip(call.error, ACTION_OUTPUT_CHARS) : 'No result recorded.';
    return {
      tool: call.name,
      summary: fallback,
      outcomes: [],
      ...(label ? { label } : {}),
    };
  }
  const results = (result.results ?? []).map((entry) => ({
    host: entry.host,
    status: entry.status,
    exitCode: entry.exitCode,
    durationMs: entry.durationMs ?? 0,
    ...(entry.stdout ? { stdout: clip(entry.stdout, DISPLAY_OUTPUT_CHARS) } : {}),
    ...(entry.stderr ? { stderr: clip(entry.stderr, DISPLAY_OUTPUT_CHARS) } : {}),
    ...(entry.skippedReason ? { skippedReason: entry.skippedReason } : {}),
    ...(entry.error ? { error: entry.error } : {}),
    ...(entry.diff ? { diff: clip(entry.diff, 20_000) } : {}),
    ...(entry.outputId ? { outputId: entry.outputId } : {}),
    ...(entry.runId ? { runId: entry.runId } : {}),
    ...(entry.background ? { background: true } : {}),
    ...(entry.truncated ? { truncated: true } : {}),
    ...(entry.originalBytes !== undefined ? { originalBytes: entry.originalBytes } : {}),
  }));
  const risk =
    result.risk === 'read-only' || result.risk === 'modifying' || result.risk === 'destructive'
      ? result.risk
      : undefined;
  const detail = typeof result.detail === 'string' && result.detail.length > 0 ? result.detail : undefined;
  const hosts = Array.isArray(result.hosts)
    ? result.hosts.filter((host): host is string => typeof host === 'string' && host.length > 0)
    : undefined;
  return {
    ...(call.id ? { id: call.id } : {}),
    tool: result.tool ?? call.name,
    ok: result.ok,
    summary: result.summary ?? (result.ok === false ? 'Tool failed.' : 'Tool completed.'),
    ...(label ? { label } : {}),
    ...(risk ? { risk } : {}),
    ...(detail ? { detail } : {}),
    ...(hosts && hosts.length > 0 ? { hosts } : {}),
    ...(command ? { command } : {}),
    outcomes: (result.results ?? []).map(outcomeOf),
    ...(resultOutput(result) ? { output: resultOutput(result) } : {}),
    ...(results.length > 0 ? { results } : {}),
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
    command: clip(result.command, 500),
    outcomes: [outcome],
    ...(output.trim() ? { output: clip(`[${result.host}]\n${output}`, ACTION_OUTPUT_CHARS) } : {}),
    results: [
      {
        host: result.host,
        status: result.skipped
          ? 'skipped'
          : result.timedOut
            ? 'timeout'
            : result.exitCode === 0
              ? 'ok'
              : 'failed',
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        ...(result.stdout ? { stdout: clip(result.stdout, DISPLAY_OUTPUT_CHARS) } : {}),
        ...(result.stderr ? { stderr: clip(result.stderr, DISPLAY_OUTPUT_CHARS) } : {}),
        ...(result.skipReason ? { skippedReason: result.skipReason } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
    ],
  };
}

function buildActions(task: TaskRecord): ContextAction[] {
  // The plan and final summary are already carried separately. Keep every
  // operational call for transcript restoration; the model-facing summary
  // below trims its own list to MAX_ACTIONS.
  const actions =
    task.toolCalls.length > 0
      ? task.toolCalls.map(actionFromToolCall)
      : task.commandResults.map(actionFromCommand);
  return actions.slice(-MAX_STORED_ACTIONS);
}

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
  return estimateMessagesChars(messages);
}

/** Use the faithful turn history when present, otherwise the legacy projection. */
function messagesForTurn(turn: ContextTurn): LLMMessage[] {
  return turn.messages && turn.messages.length > 0 ? turn.messages : turnMessages(turn);
}

/**
 * Strip provider-signed thinking, redact everything, and bound one turn's
 * history before it is written to a session. Thinking is only needed while the
 * assistant turn that produced it is still live; persisting it would store
 * secrets and invalidate its signature.
 */
export function prepareTurnMessages(
  messages: readonly LLMMessage[],
  redactor: Redactor,
): LLMMessage[] {
  const out: LLMMessage[] = [];
  for (const message of messages) {
    const content: LLMContentBlock[] = [];
    for (const block of message.content) {
      if (block.type === 'text') {
        const text = redactor.redact(block.text).trim();
        if (text) content.push({ type: 'text', text });
      } else if (block.type === 'tool_use') {
        content.push({ ...block, input: redactor.redactObject(block.input) });
      } else if (block.type === 'tool_result') {
        content.push({ ...block, content: redactor.redact(block.content) });
      }
    }
    if (content.length > 0) out.push({ role: message.role, content });
  }
  // A crash or a task-ending summarize can leave a tool call without its
  // result. A future provider request must never see an orphaned pair.
  const toolUses = new Set<string>();
  const toolResults = new Set<string>();
  for (const message of out) {
    for (const block of message.content) {
      if (block.type === 'tool_use') toolUses.add(block.id);
      else if (block.type === 'tool_result') toolResults.add(block.tool_use_id);
    }
  }
  const paired = out
    .map((message) => ({
      ...message,
      content: message.content.filter((block) => {
        if (block.type === 'tool_use') return toolResults.has(block.id);
        if (block.type === 'tool_result') return toolUses.has(block.tool_use_id);
        return true;
      }),
    }))
    .filter((message) => message.content.length > 0);
  if (paired.length === 0) return [];
  if (estimateMessagesChars(paired) <= TURN_MESSAGE_BUDGET) return paired;
  return compactMessages(paired, {
    maxChars: TURN_MESSAGE_BUDGET,
    keepRecentToolResults: 2,
  });
}

/** Convert a task (complete or in progress) into a durable context turn. */
export function contextTurnFromTask(
  task: TaskRecord,
  redactor: Redactor,
  mode?: ApprovalMode,
  messages?: readonly LLMMessage[],
): ContextTurn {
  const labels = new Map<string, string>();
  for (const step of task.activity ?? []) {
    if (step.kind === 'tool' && step.label !== undefined) labels.set(step.callId, step.label);
  }
  const actions = buildActions(task).map((action) => ({
    ...action,
    ...(action.id && labels.has(action.id) ? { label: labels.get(action.id) } : {}),
    summary: redactor.redact(action.summary),
    outcomes: action.outcomes.map((outcome) => redactor.redact(outcome)),
    ...(action.detail ? { detail: redactor.redact(action.detail) } : {}),
    ...(action.output ? { output: redactor.redact(action.output) } : {}),
  }));
  const used = new Set<number>();
  const steps: ContextStep[] = [];
  for (const step of task.activity ?? []) {
    if (step.kind === 'thinking' || step.kind === 'assistant') {
      const text = redactor.redact(step.text).trim();
      if (text) {
        steps.push({
          kind: step.kind,
          text: clip(text, 2_000),
          ...(step.kind === 'thinking' && step.durationMs !== undefined
            ? { durationMs: step.durationMs }
            : {}),
        });
      }
      continue;
    }
    const index = actions.findIndex((action) => action.id === step.callId);
    if (index >= 0 && !used.has(index)) {
      steps.push({ kind: 'tool', action: index });
      used.add(index);
    }
  }
  for (let index = 0; index < actions.length; index++) {
    if (!used.has(index)) steps.push({ kind: 'tool', action: index });
  }
  const turnMode = task.mode ?? mode;
  const storedMessages = messages ? prepareTurnMessages(messages, redactor) : [];
  return {
    id: task.id,
    prompt: redactor.redact(task.prompt),
    ...(task.mentions && task.mentions.length > 0 ? { mentions: task.mentions } : {}),
    ...(turnMode ? { mode: turnMode } : {}),
    targetExpression: task.targetExpression,
    targetHosts: [...task.targetHosts],
    ...(steps.length > 0 ? { steps: steps.slice(0, MAX_STORED_STEPS) } : {}),
    ...(task.plan
      ? {
          plan: redactor.redact(task.plan.text),
          planStatus: task.plan.status,
        }
      : {}),
    summary: redactor.redact(task.summary ?? ''),
    status: task.status,
    actions,
    ...(storedMessages.length > 0 ? { messages: storedMessages } : {}),
    startedAt: task.startedAt,
    at: task.endedAt ?? new Date().toISOString(),
  };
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
    this.summary =
      snapshot.summary.length > SUMMARY_CHAR_LIMIT
        ? snapshot.summary.slice(-SUMMARY_CHAR_LIMIT)
        : snapshot.summary;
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
    this.summary =
      next.length > SUMMARY_CHAR_LIMIT ? next.slice(-SUMMARY_CHAR_LIMIT) : next;
  }
}
