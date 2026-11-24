import type { CommandOutputSection, CommandTone, TranscriptItem } from './types.js';
import type { AgentTurnRetryState, AgentTurnState } from './state.js';
import { GLYPHS, SPINNER_FRAMES } from './design.js';
import { countLabel, formatDuration } from './format.js';

export type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;
export type HostOutputItem = Extract<TranscriptItem, { kind: 'host-output' }>;
export type UserItem = Extract<TranscriptItem, { kind: 'user' }>;
export type AssistantItem = Extract<TranscriptItem, { kind: 'assistant' }>;
export type ThinkingItem = Extract<TranscriptItem, { kind: 'thinking' }>;
export type SummaryItem = Extract<TranscriptItem, { kind: 'summary' }>;

/** A tool call and the per-host results it produced, rendered as one block. */
export interface ToolGroup {
  kind: 'tool-group';
  id: string;
  tool: ToolItem;
  outputs: HostOutputItem[];
}

export type TranscriptBlock = TranscriptItem | ToolGroup;

/**
 * Fold each tool call and the host results that follow it into a single block.
 * Host results carry the tool id; the id-less fallback keeps older transcripts
 * and synthetic results grouped correctly.
 */
export function groupTranscript(
  items: readonly TranscriptItem[],
  reuse: (group: ToolGroup) => ToolGroup = (group) => group,
): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (item.kind !== 'tool') {
      blocks.push(item);
      continue;
    }
    const outputs: HostOutputItem[] = [];
    let cursor = index + 1;
    while (cursor < items.length) {
      const next = items[cursor]!;
      if (next.kind !== 'host-output') break;
      if (next.toolId && next.toolId !== item.id) break;
      outputs.push(next);
      cursor++;
    }
    if (outputs.length === 0 && !(item.hosts && item.hosts.length > 0)) {
      blocks.push(item);
      continue;
    }
    blocks.push(reuse({ kind: 'tool-group', id: `group-${item.id}`, tool: item, outputs }));
    index = cursor - 1;
  }
  return blocks;
}

const TOOL_LABELS: Record<string, string> = {
  run_command: 'shell',
  read_file: 'read',
  write_file: 'write',
};

const TOOL_ICONS: Record<string, string> = {
  run_command: GLYPHS.collapse,
  read_file: GLYPHS.read,
  write_file: GLYPHS.write,
};

/** Human-facing labels and the summary parsed out of a tool-start event. */
export function toolParts(tool: ToolItem): {
  name: string;
  label: string;
  icon: string;
  risk?: string;
  summary: string;
  isCommand: boolean;
} {
  const match = /^(read-only|modifying|destructive):\s*([\s\S]*)$/.exec(tool.text);
  const name = tool.tool ?? 'tool';
  const risk =
    tool.risk ?? match?.[1] ?? (name === 'write_file' ? 'modifying' : undefined);
  const rawSummary = match?.[2] ?? tool.text;
  const summary =
    name === 'read_file' || name === 'write_file'
      ? rawSummary.replace(/^(read|write)\s+/, '')
      : rawSummary;
  return {
    name,
    label: TOOL_LABELS[name] ?? name,
    icon: TOOL_ICONS[name] ?? GLYPHS.collapse,
    ...(risk ? { risk } : {}),
    summary,
    isCommand: name === 'run_command',
  };
}

export type GroupTone = 'success' | 'error' | 'warning' | 'muted';

/** Overall status used for the block's left rail. */
export function groupTone(outputs: readonly HostOutputItem[]): GroupTone {
  if (outputs.length === 0) return 'muted';
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return 'error';
  }
  if (outputs.some((item) => item.status === 'running')) return 'warning';
  if (outputs.every((item) => item.status === 'skipped')) return 'muted';
  return 'success';
}

/**
 * Vertical space between top-level blocks. One blank line keeps major blocks
 * distinct; consecutive notices stay compact because they form a log run.
 */
export function blockGapBefore(
  previous: { kind: string } | undefined,
  next: { kind: string },
): number {
  if (!previous) return 0;
  if (previous.kind === 'notice' && next.kind === 'notice') return 0;
  return 1;
}

interface HostOutputCache {
  stdout?: string;
  stderr?: string;
  lineCount?: number;
  stdoutDisplay?: string;
  stderrDisplay?: string;
  tail?: { earlier: number; text: string };
}

const HOST_OUTPUT_CACHE = new WeakMap<HostOutputItem, HostOutputCache>();

function cacheFor(item: HostOutputItem): HostOutputCache {
  let cache = HOST_OUTPUT_CACHE.get(item);
  if (!cache) {
    cache = {};
    HOST_OUTPUT_CACHE.set(item, cache);
  }
  return cache;
}

function normalizedStream(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
}

function stdoutText(item: HostOutputItem): string {
  const cache = cacheFor(item);
  if (cache.stdout === undefined) cache.stdout = normalizedStream(item.stdout);
  return cache.stdout;
}

function stderrText(item: HostOutputItem): string {
  const cache = cacheFor(item);
  if (cache.stderr === undefined) cache.stderr = normalizedStream(item.stderr);
  return cache.stderr;
}

function countLines(text: string): number {
  if (!text) return 0;
  // `indexOf` is native; this runs over the whole buffer for every live chunk.
  let count = 1;
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) count++;
  return count;
}

function clipFirstLines(
  text: string,
  maxLines: number,
  note: (remaining: number) => string,
): string {
  let total = 1;
  let cut = -1;
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) {
    total++;
    if (total === maxLines + 1 && cut < 0) cut = index;
  }
  if (total <= maxLines) return text;
  return `${text.slice(0, cut)}\n${note(total - maxLines)}`;
}

function lastLines(text: string, maxLines: number): { earlier: number; text: string } {
  const total = countLines(text);
  if (total <= maxLines) return { earlier: 0, text };
  let seen = 0;
  let start = 0;
  for (let index = text.length - 1; index >= 0; index--) {
    if (text.charCodeAt(index) !== 10) continue;
    seen++;
    if (seen === maxLines) {
      start = index + 1;
      break;
    }
  }
  return { earlier: total - maxLines, text: text.slice(start) };
}

/** Number of stdout and stderr lines in a host result. */
export function hostLineCount(item: HostOutputItem): number {
  const cache = cacheFor(item);
  if (cache.lineCount === undefined) {
    cache.lineCount = countLines(stdoutText(item)) + countLines(stderrText(item));
  }
  return cache.lineCount;
}

/** Short status shown in a host section header. */
export function hostStatusLabel(item: HostOutputItem): string {
  switch (item.status) {
    case 'running':
      return 'running';
    case 'ok':
      return 'exit 0';
    case 'failed':
      return `exit ${item.exitCode ?? '?'}`;
    case 'timeout':
      return 'timed out';
    case 'skipped':
      return 'skipped';
    case 'blocked':
      return 'blocked';
    default:
      return item.status;
  }
}

export function hostStdout(item: HostOutputItem): string {
  const text = stdoutText(item);
  if (!text) return '';
  const cache = cacheFor(item);
  if (cache.stdoutDisplay === undefined) {
    cache.stdoutDisplay = clipFirstLines(
      text,
      120,
      (remaining) => `${GLYPHS.ellipsis} ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
    );
  }
  return cache.stdoutDisplay;
}

export function hostStderr(item: HostOutputItem): string {
  const text = stderrText(item);
  if (!text) return '';
  const cache = cacheFor(item);
  if (cache.stderrDisplay === undefined) {
    cache.stderrDisplay = clipFirstLines(
      text,
      60,
      (remaining) => `${GLYPHS.ellipsis} ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
    );
  }
  return cache.stderrDisplay;
}

/** Aggregate step counters shown in a collapsed agent turn. */
export interface TurnCounts {
  thoughts: number;
  commands: number;
  edits: number;
  reads: number;
}

/** A user prompt and the agent work it triggered, rendered as one turn. */
export interface AgentTurnBlock {
  kind: 'agent-turn';
  id: string;
  user?: UserItem;
  /** Narrative assistant text emitted before the final answer. */
  intermediate: AssistantItem[];
  /**
   * Chronological execution trace behind the collapsible summary. Narrative
   * assistant messages are included here too, between reasoning/tool steps.
   */
  steps: TranscriptBlock[];
  /** The answer shown directly below the execution block. */
  final?: AssistantItem | SummaryItem;
  /** Turn-scoped notices that must stay visible even while collapsed. */
  notes: TranscriptItem[];
  startedAt: number;
  finishedAt?: number;
  expanded: boolean;
  counts: TurnCounts;
  retry?: AgentTurnRetryState;
}

/** Structured result sections plus grouped host output for a command. */
export type CommandResultSection =
  | CommandOutputSection
  | { kind: 'tool-group'; group: ToolGroup }
  | { kind: 'host-output'; item: HostOutputItem };

/** One slash command and its result, rendered like `/run`. */
export interface CommandTurnBlock {
  kind: 'command-turn';
  id: string;
  prompt: string;
  sections: CommandResultSection[];
  tone?: CommandTone;
  footer?: string;
}

export type TurnBlock = TranscriptBlock | AgentTurnBlock | CommandTurnBlock;

function isExecutionBlock(block: TranscriptBlock): boolean {
  return (
    block.kind === 'thinking' ||
    block.kind === 'tool-group' ||
    block.kind === 'tool' ||
    block.kind === 'host-output' ||
    block.kind === 'plan'
  );
}

type TurnNotice = Extract<TranscriptItem, { kind: 'notice' }> & { turnId: string };
type TurnTranscriptItem =
  | AssistantItem
  | ThinkingItem
  | ToolItem
  | HostOutputItem
  | Extract<TranscriptItem, { kind: 'plan' }>
  | SummaryItem
  | TurnNotice;

function isTurnItem(item: TranscriptItem): item is TurnTranscriptItem {
  return (
    item.kind === 'assistant' ||
    item.kind === 'thinking' ||
    item.kind === 'tool' ||
    item.kind === 'host-output' ||
    item.kind === 'plan' ||
    item.kind === 'summary' ||
    (item.kind === 'notice' && item.turnId !== undefined)
  );
}

function lastIndexWhere<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index--) {
    if (predicate(items[index]!)) return index;
  }
  return -1;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Count the reasoning and tool steps inside one turn. */
export function countTurnSteps(steps: readonly TranscriptBlock[]): TurnCounts {
  const counts: TurnCounts = { thoughts: 0, commands: 0, edits: 0, reads: 0 };
  const addTool = (tool: ToolItem): void => {
    const name = toolParts(tool).name;
    if (name === 'run_command' || tool.tool === undefined) counts.commands += 1;
    else if (name === 'write_file') counts.edits += 1;
    else if (name === 'read_file') counts.reads += 1;
  };
  for (const step of steps) {
    if (step.kind === 'thinking') counts.thoughts += 1;
    else if (step.kind === 'tool-group') addTool(step.tool);
    else if (step.kind === 'tool') addTool(step);
    // A host result without a tool block still represents one command.
    else if (step.kind === 'host-output') counts.commands += 1;
  }
  return counts;
}

/** Build the compact, comma-separated counter phrase for a turn. */
export function turnStatsLine(counts: TurnCounts): string {
  const parts = [
    counts.commands > 0 ? countLabel(counts.commands, 'command') : undefined,
    counts.edits > 0 ? countLabel(counts.edits, 'edit') : undefined,
    counts.thoughts > 0 ? countLabel(counts.thoughts, 'thought') : undefined,
    counts.reads > 0 ? countLabel(counts.reads, 'read') : undefined,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(', ') : 'no steps';
}

export const TURN_SPINNER_FRAMES = SPINNER_FRAMES;

export function turnDurationMs(
  turn: Pick<AgentTurnBlock, 'startedAt' | 'finishedAt'>,
  now = Date.now(),
): number {
  const end = turn.finishedAt ?? now;
  return Math.max(0, end - turn.startedAt);
}

/** Turn timings keep one decimal place under a minute (for example `18.4s`). */
export function formatTurnDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatDuration(ms);
}

/** Retry status shown above the active turn's execution trace. */
export function retrySummaryLine(retry: AgentTurnRetryState, now = Date.now()): string {
  const seconds = Math.max(0, Math.ceil((retry.retryAt - now) / 1000));
  const wait = seconds > 0 ? `retrying in ${seconds}s` : 'retrying now';
  return `${wait} (${retry.attempt}/${retry.maxAttempts}) · ${retry.message}`;
}

/** Full summary line for the collapsed execution block. */
export function turnSummaryLine(
  turn: Pick<AgentTurnBlock, 'counts' | 'startedAt' | 'finishedAt' | 'expanded'>,
  options: { now?: number; spinner?: string; showHint?: boolean } = {},
): string {
  const active = turn.finishedAt === undefined;
  const spinner =
    options.spinner ??
    (active
      ? TURN_SPINNER_FRAMES[
          Math.floor((options.now ?? Date.now()) / 120) % TURN_SPINNER_FRAMES.length
        ]!
      : GLYPHS.ready);
  const duration = formatTurnDuration(turnDurationMs(turn, options.now));
  // Only the turn Ctrl+O actually targets advertises the shortcut; older
  // summaries remain clickable but would otherwise show a dead hint.
  const hint =
    options.showHint === false
      ? ''
      : ` · ctrl+o to ${turn.expanded ? 'collapse' : 'expand'}`;
  return `${spinner} ${turnStatsLine(turn.counts)} · ${duration}${hint}`;
}

/** Status glyph for a grouped tool result. */
export function groupIcon(outputs: readonly HostOutputItem[]): string {
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return GLYPHS.failed;
  }
  if (outputs.some((item) => item.status === 'running')) return SPINNER_FRAMES[0];
  if (outputs.length === 0) return '·';
  if (outputs.every((item) => item.status === 'skipped')) return GLYPHS.idle;
  return '✓';
}

/** Compact one-line description of a tool/command step. */
export function toolStepLine(group: ToolGroup): string {
  const parts = toolParts(group.tool);
  const icon = groupIcon(group.outputs);
  const totalHosts = Math.max(group.tool.hosts?.length ?? 0, group.outputs.length);
  const hosts = totalHosts > 0 ? ` · ${countLabel(totalHosts, 'host')}` : '';
  if (parts.isCommand) return `${icon} shell · $ ${parts.summary}${hosts}`;
  if (parts.name === 'write_file') return `${GLYPHS.write} Edit ${parts.summary}`;
  if (parts.name === 'read_file') return `${GLYPHS.read} Read ${parts.summary}`;
  return `${icon} ${parts.label}${parts.summary ? ` · ${parts.summary}` : ''}${hosts}`;
}

/** Tail of a host result, keeping the newest lines when output is long. */
export function hostTailPreview(
  item: HostOutputItem,
  maxLines = 3,
): { earlier: number; text: string } {
  if (maxLines === 3) {
    const cache = cacheFor(item);
    if (cache.tail === undefined) {
      const text = [stdoutText(item), stderrText(item)].filter(Boolean).join('\n');
      cache.tail = text ? lastLines(text, 3) : { earlier: 0, text: '' };
    }
    return cache.tail;
  }
  const text = [stdoutText(item), stderrText(item)].filter(Boolean).join('\n');
  return text ? lastLines(text, maxLines) : { earlier: 0, text: '' };
}

/**
 * Group raw transcript items into standalone blocks plus agent turns. Each turn
 * keeps the user prompt, intermediate narrative, collapsible execution steps,
 * and one final answer. Duplicate final summaries are folded away here as a
 * safety net for transcripts produced by older streams.
 */
function commandTurnFromItem(
  item: Extract<TranscriptItem, { kind: 'command' }>,
): CommandTurnBlock {
  const sections: CommandResultSection[] =
    item.sections && item.sections.length > 0
      ? item.sections
      : item.text
        ? [{ kind: item.format === 'markdown' ? 'markdown' : 'text', text: item.text }]
        : [];
  return {
    kind: 'command-turn',
    id: `command-${item.id}`,
    prompt: item.command,
    sections,
    ...(item.tone ? { tone: item.tone } : {}),
    ...(item.footer ? { footer: item.footer } : {}),
  };
}

/** `/run` uses the same prompt + result shape as any other command. */
function directCommandTurn(
  turn: { id: string; items: TranscriptItem[] },
  blocks: TranscriptBlock[],
): CommandTurnBlock {
  const toolItem = turn.items.find(
    (item): item is ToolItem => item.kind === 'tool' && item.byUser === true,
  );
  const prompt = toolItem?.userCommand ?? (toolItem ? toolParts(toolItem).summary : '');
  const sections: CommandResultSection[] = [];
  for (const block of blocks) {
    if (block.kind === 'tool-group') {
      const tool = { ...block.tool };
      delete tool.byUser;
      delete tool.userCommand;
      sections.push({ kind: 'tool-group', group: { ...block, tool } });
    } else if (block.kind === 'host-output') {
      sections.push({ kind: 'host-output', item: block });
    } else if (block.kind === 'notice') {
      sections.push({
        kind: 'notice',
        text: block.text,
        ...(block.tone ? { tone: block.tone } : {}),
      });
    } else if (block.kind === 'plan') {
      sections.push({ kind: 'plan', text: block.text, status: block.status });
    } else if (block.kind === 'summary' || block.kind === 'assistant') {
      sections.push({ kind: 'text', text: block.text });
    }
  }
  return {
    kind: 'command-turn',
    id: `command-${turn.id}`,
    prompt,
    sections,
  };
}

function sameItems(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

interface OpenTurn {
  id: string;
  user?: UserItem;
  items: TranscriptItem[];
  direct?: boolean;
}

interface CachedTurn {
  user?: UserItem;
  items: readonly TranscriptItem[];
  state?: AgentTurnState;
  block: AgentTurnBlock | CommandTurnBlock;
}

/**
 * Remembers the previous build so unchanged turns and tool groups keep their
 * object identity. Memoized rows can then skip everything except the block that
 * is streaming, whatever the length of the transcript.
 */
export class TranscriptTurnCache {
  private turns = new Map<string, CachedTurn>();
  private nextTurns = new Map<string, CachedTurn>();
  private groups = new Map<string, ToolGroup>();
  private readonly commands = new WeakMap<TranscriptItem, CommandTurnBlock>();

  begin(): void {
    this.nextTurns = new Map();
  }

  /** Forget turns that are no longer in the transcript, for example after /clear. */
  end(): void {
    this.turns = this.nextTurns;
    if (this.turns.size === 0) this.groups.clear();
  }

  turn(key: string, entry: Omit<CachedTurn, 'block'>, build: () => CachedTurn['block']): CachedTurn['block'] {
    const previous = this.turns.get(key);
    const block =
      previous &&
      previous.user === entry.user &&
      previous.state === entry.state &&
      sameItems(previous.items, entry.items)
        ? previous.block
        : build();
    this.nextTurns.set(key, { ...entry, block });
    return block;
  }

  command(item: Extract<TranscriptItem, { kind: 'command' }>): CommandTurnBlock {
    let block = this.commands.get(item);
    if (!block) {
      block = commandTurnFromItem(item);
      this.commands.set(item, block);
    }
    return block;
  }

  group = (next: ToolGroup): ToolGroup => {
    const previous = this.groups.get(next.id);
    if (previous && previous.tool === next.tool && sameItems(previous.outputs, next.outputs)) {
      return previous;
    }
    this.groups.set(next.id, next);
    return next;
  };
}

export function buildTranscriptTurns(
  items: readonly TranscriptItem[],
  turns: Record<string, AgentTurnState> = {},
  cache = new TranscriptTurnCache(),
): TurnBlock[] {
  const output: TurnBlock[] = [];
  cache.begin();
  const queued: UserItem[] = [];
  let current: OpenTurn | undefined;

  const build = (turn: OpenTurn): AgentTurnBlock | CommandTurnBlock => {
    const blocks = groupTranscript(turn.items, cache.group);
    if (turn.direct) {
      // `/run` is an operator command, not an agent turn: use the shared
      // command prompt + result layout.
      return directCommandTurn(turn, blocks);
    }
    const lastExecution = lastIndexWhere(blocks, isExecutionBlock);
    const summaryIndex = lastIndexWhere(blocks, (block) => block.kind === 'summary');
    let finalIndex = -1;
    if (summaryIndex >= 0) {
      finalIndex = summaryIndex;
    } else {
      for (let index = blocks.length - 1; index >= 0; index--) {
        const block = blocks[index]!;
        if (block.kind === 'assistant' && (lastExecution < 0 || index > lastExecution)) {
          finalIndex = index;
          break;
        }
      }
    }

    const intermediate: AssistantItem[] = [];
    const steps: TranscriptBlock[] = [];
    const notes: TranscriptItem[] = [];
    let final: AssistantItem | SummaryItem | undefined;
    blocks.forEach((block, index) => {
      if (index === finalIndex) {
        if (block.kind === 'assistant' || block.kind === 'summary') final = block;
        return;
      }
      if (block.kind === 'assistant') {
        intermediate.push(block);
        // Keep narrative in chronological order with the reasoning/tool trace.
        steps.push(block);
      } else if (block.kind === 'summary') {
        // Only the last summary is the answer; older ones are duplicates.
      } else if (block.kind === 'notice') {
        notes.push(block);
      } else if (isExecutionBlock(block)) {
        steps.push(block);
      } else {
        notes.push(block as TranscriptItem);
      }
    });

    // A streamed final assistant message and the task summary carry the same
    // text. Keep one answer only.
    if (final?.kind === 'summary') {
      const last = intermediate[intermediate.length - 1];
      if (last && normalizeText(last.text) === normalizeText(final.text)) {
        intermediate.pop();
        const stepIndex = steps.lastIndexOf(last);
        if (stepIndex >= 0) steps.splice(stepIndex, 1);
        final = last;
      }
    }

    const counts = countTurnSteps(steps);
    const first = turn.items[0];
    const state = turns[turn.id];
    const startedAt = state?.startedAt ?? turn.user?.at ?? first?.at ?? Date.now();
    const finishedAt =
      state?.finishedAt ?? (final?.kind === 'summary' ? final.at : undefined);
    const agentTurn: AgentTurnBlock = {
      kind: 'agent-turn',
      id: turn.id,
      ...(turn.user ? { user: turn.user } : {}),
      intermediate,
      steps,
      ...(final ? { final } : {}),
      notes,
      startedAt,
      ...(finishedAt !== undefined ? { finishedAt } : {}),
      expanded: state?.expanded ?? false,
      counts,
      ...(state?.retry ? { retry: state.retry } : {}),
    };
    return agentTurn;
  };

  const flush = (): void => {
    if (!current) return;
    const turn = current;
    current = undefined;
    const state = turns[turn.id];
    output.push(
      cache.turn(
        // The same turn id can be flushed twice when standalone items split it.
        `${turn.id}:${turn.user?.id ?? turn.items[0]?.id ?? ''}`,
        { items: turn.items, ...(turn.user ? { user: turn.user } : {}), ...(state ? { state } : {}) },
        () => build(turn),
      ),
    );
  };

  for (const item of items) {
    if (item.kind === 'command') {
      flush();
      output.push(cache.command(item));
      continue;
    }
    if (item.kind === 'user') {
      // A queued prompt can be appended while its predecessor is still
      // streaming. Keep it out of turn grouping until it starts; otherwise it
      // would split the running turn into two visual blocks.
      if (item.queued) {
        queued.push(item);
        continue;
      }
      flush();
      current = { id: item.turnId ?? item.id, user: item, items: [] };
      continue;
    }
    if (item.kind === 'tool' && item.byUser) {
      flush();
      current = { id: item.turnId ?? item.id, items: [item], direct: true };
      continue;
    }
    if (isTurnItem(item)) {
      if (item.turnId) {
        if (!current || current.id !== item.turnId) {
          flush();
          current = { id: item.turnId, items: [] };
        }
      } else if (!current) {
        current = { id: `turn-${item.id}`, items: [] };
      }
      current.items.push(item);
      continue;
    }
    flush();
    output.push(item);
  }
  flush();
  cache.end();
  for (const item of queued) {
    output.push({
      kind: 'agent-turn',
      id: item.id,
      user: item,
      intermediate: [],
      steps: [],
      notes: [],
      startedAt: item.at,
      expanded: false,
      counts: { thoughts: 0, commands: 0, edits: 0, reads: 0 },
    });
  }
  return output;
}
