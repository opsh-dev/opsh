import { toolCountKey } from '../../tools/catalog.js';
import { GLYPHS, SPINNER_FRAMES } from '../design.js';
import { countLabel, formatDuration } from '../format.js';
import type {
  AgentTurnBlock,
  HostOutputItem,
  ToolItem,
  TranscriptBlock,
  TurnCounts,
} from './blocks.js';
import type { AgentTurnRetryState } from './types.js';

export function emptyTurnCounts(): TurnCounts {
  return {
    thoughts: 0,
    commands: 0,
    edits: 0,
    reads: 0,
    searches: 0,
    other: 0,
    failed: 0,
    running: 0,
  };
}

type CallState = 'running' | 'done' | 'failed';

function outputState(outputs: readonly HostOutputItem[]): CallState {
  if (outputs.some((item) => item.status === 'running')) return 'running';
  if (
    outputs.some(
      (item) =>
        item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked',
    )
  ) {
    return 'failed';
  }
  return 'done';
}

function callState(
  tool: ToolItem,
  outputs: readonly HostOutputItem[],
  active: boolean,
): CallState {
  if (outputs.length > 0) return outputState(outputs);
  if (tool.ok !== undefined) return tool.ok ? 'done' : 'failed';
  // A finished turn cannot still be waiting for a tool, even when an older
  // restored snapshot omitted the result status.
  return active ? 'running' : 'done';
}

/** Count finished tools by bucket, plus active and failed calls. */
export function countTurnSteps(
  steps: readonly TranscriptBlock[],
  options: { active?: boolean } = {},
): TurnCounts {
  const active = options.active ?? true;
  const counts = emptyTurnCounts();
  const addTool = (tool: ToolItem, outputs: readonly HostOutputItem[] = []): void => {
    const state = callState(tool, outputs, active);
    if (state === 'running') {
      counts.running += 1;
      return;
    }
    counts[toolCountKey(tool.tool ?? 'tool')] += 1;
    if (state === 'failed') counts.failed += 1;
  };
  for (const step of steps) {
    if (step.kind === 'thinking') counts.thoughts += 1;
    else if (step.kind === 'tool-group') addTool(step.tool, step.outputs);
    else if (step.kind === 'tool') addTool(step);
    else if (step.kind === 'host-output') {
      // A host result without a tool block still represents one command.
      if (step.status === 'running' && active) counts.running += 1;
      else {
        counts.commands += 1;
        if (
          step.status === 'failed' ||
          step.status === 'timeout' ||
          step.status === 'blocked'
        ) {
          counts.failed += 1;
        }
      }
    }
  }
  return counts;
}

/** Total finished tool calls in a turn, across every catalog bucket. */
export function turnToolCount(counts: TurnCounts): number {
  return counts.commands + counts.edits + counts.reads + counts.searches + counts.other;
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

function statusBreakdown(counts: TurnCounts): string[] {
  return [
    counts.running > 0 ? `${counts.running} running` : '',
    counts.failed > 0 ? `${counts.failed} failed` : '',
  ].filter((part) => part.length > 0);
}

function thoughtLabel(counts: TurnCounts): string {
  return counts.thoughts > 0 ? countLabel(counts.thoughts, 'thought') : '';
}

function collapsedBreakdown(counts: TurnCounts, active: boolean): string {
  // The collapsed row stays quiet: count started calls by total and keep the
  // running/failed status detail for the expanded breakdown.
  const total = turnToolCount(counts) + counts.running;
  const parts = [
    total > 0 ? countLabel(total, 'tool') : '',
    thoughtLabel(counts),
  ].filter((part) => part.length > 0);
  if (parts.length > 0) return parts.join(', ');
  return active ? 'Thinking…' : 'no tools';
}

function expandedBreakdown(counts: TurnCounts, active: boolean): string {
  const parts = [
    counts.commands > 0 ? countLabel(counts.commands, 'command') : '',
    counts.edits > 0 ? countLabel(counts.edits, 'edit') : '',
    counts.reads > 0 ? countLabel(counts.reads, 'read') : '',
    counts.searches > 0 ? countLabel(counts.searches, 'search', 'searches') : '',
    counts.other > 0 ? countLabel(counts.other, 'tool') : '',
    thoughtLabel(counts),
    ...statusBreakdown(counts),
  ].filter((part) => part.length > 0);
  if (parts.length > 0) return parts.join(', ');
  return active ? 'Thinking…' : 'no tools';
}

/** Full summary line for the collapsed execution block. */
export function turnSummaryLine(
  turn: Pick<AgentTurnBlock, 'counts' | 'startedAt' | 'finishedAt' | 'expanded'>,
  options: { now?: number; spinner?: string; showHint?: boolean; maxWidth?: number } = {},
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
  const label = turn.expanded
    ? expandedBreakdown(turn.counts, active)
    : collapsedBreakdown(turn.counts, active);
  // Only the turn Ctrl+O actually targets advertises the shortcut; older
  // summaries remain clickable but would otherwise show a dead hint.
  const hint =
    options.showHint === false
      ? ''
      : ` · ctrl+o to ${turn.expanded ? 'collapse' : 'expand'}`;
  const full = `${spinner} ${label} · ${duration}${hint}`;
  // The expanded summary is the detail view, so allow it to wrap. Only the
  // collapsed summary must stay on one row.
  if (turn.expanded || options.maxWidth === undefined || full.length <= options.maxWidth) {
    return full;
  }

  // Keep the collapsed line on one row: drop the duration first, then the
  // hint, but keep the tool, thought, and failure counts.
  const compact = collapsedBreakdown(turn.counts, active);
  const shorter = `${spinner} ${compact} · ${duration}${hint}`;
  if (shorter.length <= options.maxWidth) return shorter;
  const shortest = `${spinner} ${compact}${hint}`;
  if (shortest.length <= options.maxWidth) return shortest;
  return `${spinner} ${compact}`;
}
