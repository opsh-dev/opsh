import { GLYPHS, SPINNER_FRAMES } from '../design.js';
import { countLabel, formatDuration } from '../format.js';
import type { AgentTurnBlock, ToolItem, TranscriptBlock, TurnCounts } from './blocks.js';
import { toolParts } from './toolGroup.js';
import type { AgentTurnRetryState } from './types.js';

/** Count the reasoning and tool steps inside one turn. */
export function countTurnSteps(steps: readonly TranscriptBlock[]): TurnCounts {
  const counts: TurnCounts = { thoughts: 0, commands: 0, edits: 0, reads: 0, searches: 0 };
  const addTool = (tool: ToolItem): void => {
    const name = toolParts(tool).name;
    if (name === 'run_command' || tool.tool === undefined) counts.commands += 1;
    else if (name === 'write_file' || name === 'edit_file') counts.edits += 1;
    else if (name === 'read_file') counts.reads += 1;
    else if (name === 'grep' || name === 'glob') counts.searches += 1;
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
    counts.searches > 0 ? countLabel(counts.searches, 'search') : undefined,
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
