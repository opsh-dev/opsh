import type { AgentTurnRetryState } from './types.js';
import type { TranscriptItem } from './types.js';
import type { WelcomeInfo } from './welcome.js';
import { blockGapBefore } from './transcriptModel.js';
import type {
  AgentTurnBlock,
  AssistantItem,
  CommandTurnBlock,
  SummaryItem,
  TranscriptBlock,
  TurnBlock,
  TurnCounts,
  UserItem,
} from './blocks.js';

/**
 * One independently rendered strip of the transcript. Agent turns are flattened
 * into rows so a long execution trace can be virtualized step by step and a
 * streaming token only re-renders the row it belongs to.
 */
export type TranscriptRow = { key: string; gap: number } & (
  | { kind: 'welcome'; info: WelcomeInfo }
  | { kind: 'block'; block: TranscriptBlock }
  | { kind: 'command'; turn: CommandTurnBlock }
  | { kind: 'prompt'; item: UserItem }
  | { kind: 'retry'; retry: AgentTurnRetryState }
  // Counters are spread into the row so it compares by value.
  | ({
      kind: 'summary';
      turnId: string;
      startedAt: number;
      finishedAt?: number;
      waitedMs?: number;
      waitingSince?: number;
      expanded: boolean;
      showHint: boolean;
      transfer?: string;
    } & TurnCounts)
  | { kind: 'step'; block: TranscriptBlock; first: boolean }
  | { kind: 'note'; item: TranscriptItem }
  | { kind: 'final'; item: AssistantItem | SummaryItem }
);

function sameRow(left: TranscriptRow, right: TranscriptRow): boolean {
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function pushTurnRows(
  turn: AgentTurnBlock,
  gap: number,
  showHint: boolean,
  push: (row: TranscriptRow) => void,
): void {
  if (turn.user) push({ key: `${turn.id}:prompt`, gap, kind: 'prompt', item: turn.user });
  // Everything below the prompt is one blank line apart. Without a prompt the
  // first row also carries the gap that separates the turn from its neighbor.
  let pending = turn.user ? 0 : gap;
  const nextGap = (): number => {
    const value = 1 + pending;
    pending = 0;
    return value;
  };
  if (turn.retry) push({ key: `${turn.id}:retry`, gap: nextGap(), kind: 'retry', retry: turn.retry });
  if (turn.steps.length > 0) {
    push({
      key: `${turn.id}:summary`,
      gap: nextGap(),
      kind: 'summary',
      turnId: turn.id,
      ...turn.counts,
      startedAt: turn.startedAt,
      ...(turn.finishedAt !== undefined ? { finishedAt: turn.finishedAt } : {}),
      ...(turn.waitedMs ? { waitedMs: turn.waitedMs } : {}),
      ...(turn.waitingSince !== undefined ? { waitingSince: turn.waitingSince } : {}),
      expanded: turn.expanded,
      showHint,
      ...(turn.transfer ? { transfer: turn.transfer } : {}),
    });
    if (turn.expanded) {
      turn.steps.forEach((block, index) => {
        // Steps share one continuous rail, so the space between them is inside
        // the row (see `first`) instead of a gap that would break the line.
        push({
          key: `${turn.id}:step:${block.id}`,
          gap: index === 0 ? nextGap() : 0,
          kind: 'step',
          block,
          first: index === 0,
        });
      });
    }
  }
  for (const item of turn.notes) {
    push({ key: `${turn.id}:note:${item.id}`, gap: nextGap(), kind: 'note', item });
  }
  if (turn.final) push({ key: `${turn.id}:final`, gap: nextGap(), kind: 'final', item: turn.final });
  for (const item of turn.afterFinal) {
    push({ key: `${turn.id}:after:${item.id}`, gap: nextGap(), kind: 'note', item });
  }
}

/**
 * Flatten transcript blocks into rows. Rows that did not change since
 * `previous` keep their identity so memoized components skip them.
 */
export function buildTranscriptRows(
  blocks: readonly TurnBlock[],
  options: {
    welcome?: boolean;
    welcomeInfo?: WelcomeInfo;
    previous?: readonly TranscriptRow[];
  } = {},
): TranscriptRow[] {
  const known = new Map(options.previous?.map((row) => [row.key, row]));
  const seen = new Set<string>();
  const rows: TranscriptRow[] = [];
  const push = (row: TranscriptRow): void => {
    let next = row;
    for (let copy = 2; seen.has(next.key); copy++) next = { ...row, key: `${row.key}#${copy}` };
    seen.add(next.key);
    const before = known.get(next.key);
    rows.push(before && sameRow(before, next) ? before : next);
  };

  if (options.welcome) {
    push({
      key: 'welcome',
      gap: 0,
      kind: 'welcome',
      info: options.welcomeInfo ?? { hostCount: 0, targetCount: 0 },
    });
  }

  // Ctrl+O targets the newest agent turn. Only that summary advertises the
  // shortcut; older summaries still toggle on click but no longer show it.
  let hintIndex = blocks.length - 1;
  while (hintIndex >= 0) {
    const block = blocks[hintIndex]!;
    if (block.kind === 'agent-turn' && block.user?.queued !== true) break;
    hintIndex--;
  }
  const hintBlock = blocks[hintIndex];
  const hintTurnId = hintBlock?.kind === 'agent-turn' ? hintBlock.id : undefined;

  blocks.forEach((block, index) => {
    const gap = blockGapBefore(index > 0 ? blocks[index - 1] : undefined, block);
    if (block.kind === 'agent-turn') {
      pushTurnRows(block, gap, block.id === hintTurnId, push);
    } else if (block.kind === 'command-turn') {
      push({ key: block.id, gap, kind: 'command', turn: block });
    } else {
      push({ key: block.id, gap, kind: 'block', block });
    }
  });
  return rows;
}
