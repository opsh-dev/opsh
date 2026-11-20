import type { LLMContentBlock, LLMMessage } from '../../llm/types.js';

/** Default model-facing message budget for one task, in characters (~20k tokens). */
export const DEFAULT_MAX_CONTEXT_CHARS = 80_000;
/** Newest tool results kept intact before older output is shortened. */
export const DEFAULT_KEEP_RECENT_TOOL_RESULTS = 2;
/** Characters kept from a shortened tool result. */
export const DEFAULT_TOOL_RESULT_EXCERPT_CHARS = 1_500;

const OMITTED = '[tool output omitted to save context; full output is in the task history]';

function writeOmitted(chars: number): string {
  return `[content omitted to save context: ${chars} characters; full content is in the task history]`;
}

export interface CompactionOptions {
  /** Character budget for the messages sent to the model. */
  maxChars: number;
  /** Newest tool results left untouched. Defaults to 2. */
  keepRecentToolResults?: number;
  /** Characters kept from each shortened tool result. Defaults to 1,500. */
  excerptChars?: number;
}

type ToolResultBlock = Extract<LLMContentBlock, { type: 'tool_result' }>;
type ToolUseBlock = Extract<LLMContentBlock, { type: 'tool_use' }>;

interface BlockRef<T> {
  messageIndex: number;
  block: T;
}

/** Estimated characters of one content block as the model receives it. */
export function estimateContentChars(block: LLMContentBlock): number {
  switch (block.type) {
    case 'text':
      return block.text.length;
    case 'thinking':
      return block.thinking.length;
    case 'redacted_thinking':
      return block.data.length;
    case 'tool_use':
      return block.name.length + JSON.stringify(block.input).length;
    case 'tool_result':
      return block.content.length;
  }
}

/** Estimated characters of a message history. */
export function estimateMessagesChars(messages: readonly LLMMessage[]): number {
  let total = 0;
  for (const message of messages) {
    for (const block of message.content) total += estimateContentChars(block);
  }
  return total;
}

function collectToolResults(messages: readonly LLMMessage[]): Array<BlockRef<ToolResultBlock>> {
  const refs: Array<BlockRef<ToolResultBlock>> = [];
  messages.forEach((message, messageIndex) => {
    for (const block of message.content) {
      if (block.type === 'tool_result') refs.push({ messageIndex, block });
    }
  });
  return refs;
}

function collectToolUses(messages: readonly LLMMessage[]): Array<BlockRef<ToolUseBlock>> {
  const refs: Array<BlockRef<ToolUseBlock>> = [];
  messages.forEach((message, messageIndex) => {
    for (const block of message.content) {
      if (block.type === 'tool_use') refs.push({ messageIndex, block });
    }
  });
  return refs;
}

/** Clip the middle of a string, keeping its start and end and fitting the character budget. */
function clipMiddle(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  const note = `\n[... ${chars.length - maxChars} characters omitted to save context; full output is in the task history ...]\n`;
  const budget = Math.max(0, maxChars - note.length);
  if (budget === 0) return note.trim();
  const head = Math.floor(budget * 0.6);
  const tail = budget - head;
  return `${chars.slice(0, head).join('')}${note}${tail > 0 ? chars.slice(-tail).join('') : ''}`;
}

/**
 * Keep the model-facing message history inside a character budget.
 *
 * The newest tool results stay intact because they usually answer the step the
 * model is working on. Older output is shortened first, then omitted entirely;
 * only then are old `write_file` bodies stubbed, and assistant text is clipped
 * as a last resort. Thinking blocks are never altered: providers sign them and
 * reject a changed replay. The input messages are not mutated.
 */
export function compactMessages(
  messages: readonly LLMMessage[],
  options: CompactionOptions,
): LLMMessage[] {
  const maxChars = Math.max(1, Math.floor(options.maxChars));
  if (estimateMessagesChars(messages) <= maxChars) return messages as LLMMessage[];

  const keep = Math.max(0, Math.floor(options.keepRecentToolResults ?? DEFAULT_KEEP_RECENT_TOOL_RESULTS));
  const excerptChars = Math.max(200, Math.floor(options.excerptChars ?? DEFAULT_TOOL_RESULT_EXCERPT_CHARS));

  const out: LLMMessage[] = messages.map((message) => ({
    ...message,
    content: message.content.map((block) => ({ ...block })),
  }));
  let total = estimateMessagesChars(out);

  const results = collectToolResults(out);
  const protectedResults = new Set(
    results.slice(Math.max(0, results.length - keep)).map((ref) => ref.block),
  );

  const replace = (ref: BlockRef<ToolResultBlock>, text: string): void => {
    const before = ref.block.content.length;
    if (text.length >= before) return;
    ref.block.content = text;
    total -= before - text.length;
  };

  // 1. Shorten older results, newest first, so the model keeps the most relevant detail.
  for (let index = results.length - 1; index >= 0 && total > maxChars; index--) {
    const ref = results[index]!;
    if (protectedResults.has(ref.block)) continue;
    replace(ref, clipMiddle(ref.block.content, excerptChars));
  }

  // 2. Omit whatever still does not fit.
  for (let index = results.length - 1; index >= 0 && total > maxChars; index--) {
    const ref = results[index]!;
    if (protectedResults.has(ref.block)) continue;
    replace(ref, OMITTED);
  }

  // 3. Stub old write bodies. They are the largest tool inputs and the file is
  // already written; the task record still holds the full content.
  if (total > maxChars) {
    for (const ref of collectToolUses(out)) {
      if (total <= maxChars) break;
      if (ref.block.name !== 'write_file') continue;
      // Never touch the newest exchange; its body is still the model's working state.
      if (ref.messageIndex >= out.length - 2) continue;
      const content = ref.block.input.content;
      if (typeof content !== 'string' || content.length === 0) continue;
      const before = estimateContentChars(ref.block);
      ref.block.input = { ...ref.block.input, content: writeOmitted(content.length) };
      total -= before - estimateContentChars(ref.block);
    }
  }

  // 4. Last resort: shortened assistant text, never thinking blocks or the
  // opening prompt. This only triggers when fixed text alone is over budget.
  if (total > maxChars) {
    for (let index = 0; index < out.length - 2 && total > maxChars; index++) {
      if (index === 0) continue;
      for (const block of out[index]!.content) {
        if (block.type !== 'text') continue;
        const next = clipMiddle(block.text, excerptChars);
        if (next.length >= block.text.length) continue;
        total -= block.text.length - next.length;
        block.text = next;
      }
    }
  }

  return out;
}
