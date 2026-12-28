import type {
  AgentTurnBlock,
  AssistantItem,
  CommandResultSection,
  CommandTurnBlock,
  HostOutputItem,
  SummaryItem,
  ThinkingItem,
  ToolGroup,
  ToolItem,
  TranscriptBlock,
  TurnBlock,
  UserItem,
} from './blocks.js';
import { toolParts } from './toolGroup.js';
import { countTurnSteps, emptyTurnCounts, turnTransfer } from './turnSummary.js';
import type { AgentTurnState, TranscriptItem } from './types.js';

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
  // Parallel tools emit both tool-start events before their host results, so
  // grouping only the immediately following results leaves the headers empty
  // and the results stranded. Index explicit results by tool id first.
  const byTool = new Map<string, number[]>();
  items.forEach((item, index) => {
    if (item.kind !== 'host-output' || !item.toolId) return;
    const indexes = byTool.get(item.toolId) ?? [];
    indexes.push(index);
    byTool.set(item.toolId, indexes);
  });
  const consumed = new Set<number>();

  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (item.kind === 'host-output') {
      // Explicit results were already claimed by their tool header above.
      if (!consumed.has(index)) blocks.push(item);
      continue;
    }
    if (item.kind !== 'tool') {
      blocks.push(item);
      continue;
    }

    const selected = new Set<number>();
    for (const resultIndex of byTool.get(item.id) ?? []) {
      if (resultIndex > index) selected.add(resultIndex);
    }
    // Older streams and synthetic results omit toolId. Keep the historical
    // immediate-sibling fallback for those, but never steal another tool's
    // explicit result.
    for (let cursor = index + 1; cursor < items.length; cursor++) {
      const next = items[cursor]!;
      if (next.kind !== 'host-output') break;
      if (next.toolId) {
        if (next.toolId !== item.id) break;
        continue;
      }
      selected.add(cursor);
    }

    const outputs: HostOutputItem[] = [...selected]
      .sort((left, right) => left - right)
      .map((resultIndex) => {
        consumed.add(resultIndex);
        return items[resultIndex] as HostOutputItem;
      });
    if (outputs.length === 0 && !(item.hosts && item.hosts.length > 0)) {
      blocks.push(item);
      continue;
    }
    blocks.push(reuse({ kind: 'tool-group', id: `group-${item.id}`, tool: item, outputs }));
  }
  return blocks;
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
    let answerIndex = -1;
    for (let index = blocks.length - 1; index >= 0; index--) {
      const block = blocks[index]!;
      if (block.kind === 'assistant' && (lastExecution < 0 || index > lastExecution)) {
        answerIndex = index;
        break;
      }
    }
    const summaryBlock = summaryIndex >= 0 ? blocks[summaryIndex] : undefined;
    const answerBlock = answerIndex >= 0 ? blocks[answerIndex] : undefined;
    // A cancelled task that already streamed part of its answer keeps that
    // text as the final answer; the cancellation message becomes a trailing
    // status line instead of replacing the output.
    const cancelledWithAnswer =
      summaryBlock?.kind === 'summary' &&
      summaryBlock.status === 'cancelled' &&
      answerBlock?.kind === 'assistant' &&
      answerBlock.text.trim().length > 0;
    const finalIndex = cancelledWithAnswer ? answerIndex : summaryIndex >= 0 ? summaryIndex : answerIndex;

    const intermediate: AssistantItem[] = [];
    const steps: TranscriptBlock[] = [];
    const notes: TranscriptItem[] = [];
    const afterFinal: TranscriptItem[] = [];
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
        if (cancelledWithAnswer && index === summaryIndex) {
          afterFinal.push({
            id: block.id,
            kind: 'notice',
            text: block.text,
            at: block.at,
            tone: 'info',
            ...(block.turnId ? { turnId: block.turnId } : {}),
          });
        }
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

    const first = turn.items[0];
    const state = turns[turn.id];
    const startedAt = state?.startedAt ?? turn.user?.at ?? first?.at ?? Date.now();
    const finishedAt =
      state?.finishedAt ??
      (final?.kind === 'summary'
        ? final.at
        : summaryBlock?.kind === 'summary'
          ? summaryBlock.at
          : undefined);
    const counts = countTurnSteps(steps, { active: finishedAt === undefined });
    const transfer = finishedAt === undefined ? turnTransfer(steps) : undefined;
    const agentTurn: AgentTurnBlock = {
      kind: 'agent-turn',
      id: turn.id,
      ...(turn.user ? { user: turn.user } : {}),
      intermediate,
      steps,
      ...(final ? { final } : {}),
      notes,
      afterFinal,
      startedAt,
      ...(finishedAt !== undefined ? { finishedAt } : {}),
      ...(state?.waitedMs ? { waitedMs: state.waitedMs } : {}),
      ...(state?.waitingSince !== undefined ? { waitingSince: state.waitingSince } : {}),
      expanded: state?.expanded ?? false,
      counts,
      ...(transfer ? { transfer } : {}),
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
      afterFinal: [],
      startedAt: item.at,
      expanded: false,
      counts: emptyTurnCounts(),
    });
  }
  return output;
}
