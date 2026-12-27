import type { Tone } from '../../util/tone.js';
import type { AgentTurnRetryState, CommandOutputSection, TranscriptItem } from './types.js';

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

/** Aggregate tool-call counters shown in a collapsed agent turn. */
export interface TurnCounts {
  thoughts: number;
  commands: number;
  edits: number;
  reads: number;
  searches: number;
  /** Finished tools outside the command/file/search buckets. */
  other: number;
  /** Finished calls that failed, timed out, or were blocked. */
  failed: number;
  /** Calls that have started but not finished yet. */
  running: number;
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
  /** Status lines shown after the final answer, such as an operator cancel. */
  afterFinal: TranscriptItem[];
  startedAt: number;
  finishedAt?: number;
  /** Total time spent waiting for the operator, excluded from the duration. */
  waitedMs?: number;
  /** Set while an approval, question, or secret prompt is open. */
  waitingSince?: number;
  expanded: boolean;
  counts: TurnCounts;
  /** A file transfer the turn is waiting for. */
  transfer?: string;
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
  tone?: Tone;
  footer?: string;
}

export type TurnBlock = TranscriptBlock | AgentTurnBlock | CommandTurnBlock;
