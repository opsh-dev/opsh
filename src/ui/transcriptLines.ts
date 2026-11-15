import type { TranscriptItem } from './AppController.js';
import { blankLine, type RenderLine } from './renderLine.js';
import {
  buildAssistant,
  buildCommand,
  buildHostOutput,
  buildNotice,
  buildThinking,
  buildToolGroup,
  buildToolLine,
  buildUser,
} from './transcriptBlocks.js';
import {
  buildAudit,
  buildPlan,
  buildReport,
  buildSummary,
  buildWelcome,
} from './transcriptPanels.js';
import { blockGapBefore, type TranscriptBlock } from './transcriptLayout.js';

export interface TranscriptModel {
  lines: RenderLine[];
  /** Rendered height of each block, including its leading gap and trailing pad. */
  heights: number[];
}

interface CacheEntry {
  width: number;
  showThinking: boolean;
  group: boolean;
  outputs?: readonly TranscriptItem[];
  lines: RenderLine[];
}

const cache = new WeakMap<object, CacheEntry>();

function sameOutputs(
  cached: readonly TranscriptItem[] | undefined,
  outputs: readonly TranscriptItem[],
): boolean {
  if (!cached || cached.length !== outputs.length) return false;
  return cached.every((item, index) => item === outputs[index]);
}

function buildBlockLines(
  block: TranscriptBlock,
  width: number,
  showThinking: boolean,
): RenderLine[] {
  switch (block.kind) {
    case 'tool-group':
      return buildToolGroup(block, width);
    case 'user':
      return buildUser(block, width);
    case 'assistant':
      return buildAssistant(block, width);
    case 'thinking':
      return buildThinking(block, width, showThinking);
    case 'notice':
      return buildNotice(block, width);
    case 'command':
      return buildCommand(block, width);
    case 'tool':
      return buildToolLine(block, width);
    case 'plan':
      return buildPlan(block, width);
    case 'summary':
      return buildSummary(block, width);
    case 'host-output':
      return buildHostOutput(block, width);
    case 'report':
      return buildReport(block, width);
    case 'audit':
      return buildAudit(block, width);
    default:
      return [];
  }
}

export function blockLines(
  block: TranscriptBlock,
  width: number,
  showThinking: boolean,
): RenderLine[] {
  const budget = Math.max(1, Math.trunc(width));
  const group = block.kind === 'tool-group';
  const key = group ? block.tool : block;
  const cached = cache.get(key);
  if (
    cached &&
    cached.width === budget &&
    cached.showThinking === showThinking &&
    cached.group === group &&
    (!group || sameOutputs(cached.outputs, (block as { outputs: readonly TranscriptItem[] }).outputs))
  ) {
    return cached.lines;
  }
  const lines = buildBlockLines(block, budget, showThinking);
  cache.set(key, {
    width: budget,
    showThinking,
    group,
    ...(group ? { outputs: (block as { outputs: readonly TranscriptItem[] }).outputs } : {}),
    lines,
  });
  return lines;
}

/**
 * Flatten the transcript into wrapped terminal rows. Keeping the rows here
 * means the renderer, scroll model, and mouse selection all use the same text
 * and geometry.
 */
export function buildTranscriptModel(
  blocks: readonly TranscriptBlock[],
  width: number,
  showThinking: boolean,
): TranscriptModel {
  if (blocks.length === 0) {
    return { lines: buildWelcome(width), heights: [] };
  }
  const lines: RenderLine[] = [];
  const heights: number[] = [];
  blocks.forEach((block, index) => {
    const gap = blockGapBefore(index > 0 ? blocks[index - 1] : undefined, block);
    if (gap > 0) lines.push(blankLine());
    const blockRows = blockLines(block, width, showThinking);
    lines.push(...blockRows);
    heights.push(gap + blockRows.length + (index === blocks.length - 1 ? 1 : 0));
  });
  // Trailing pad matches the old one-line margin below the last block so the
  // prompt does not sit directly against the final row.
  lines.push(blankLine());
  return { lines, heights };
}
