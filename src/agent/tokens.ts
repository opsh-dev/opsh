import type { LLMMessage, LLMToolDefinition } from '../llm/types.js';
import { estimateMessagesChars } from './compaction.js';

/**
 * Providers do not share a tokenizer, and calling one locally would add a
 * large dependency for every model family. A character ratio is accurate
 * enough to choose a compaction point, and `calibrateCharsPerToken` corrects
 * it from the provider's reported prompt size after the first response.
 */
export const DEFAULT_CHARS_PER_TOKEN = 3.5;
export const MIN_CHARS_PER_TOKEN = 1.5;
export const MAX_CHARS_PER_TOKEN = 6;

/** Never compact below a request this small; the summary and tail need room. */
export const MIN_PROMPT_TOKENS = 1_024;

export interface PromptBudget {
  contextWindow: number;
  promptTokens: number;
  reservedOutputTokens: number;
  bufferTokens: number;
}

/**
 * Reserve room for the response and for the next step's growth. The buffer is
 * 15% of the window, with a 16k floor for windows of 100k tokens or more; the
 * output reserve is the request's `maxTokens`, clamped so a small window still
 * leaves a usable prompt.
 */
export function promptBudget(contextWindow: number, maxOutputTokens: number): PromptBudget {
  const window = Math.max(2_048, Math.floor(contextWindow));
  // Above 100k, keep at least 16k free for the next step's output; below it,
  // 15% is already a large share and a 16k floor would starve the prompt.
  const share = Math.floor(window * 0.15);
  const bufferTokens =
    window >= 100_000 ? Math.max(16_000, share) : Math.max(1_024, share);
  const maxOutput = Math.max(256, Math.floor(maxOutputTokens));
  const reservedOutputTokens = Math.max(
    256,
    Math.min(maxOutput, window - bufferTokens - MIN_PROMPT_TOKENS),
  );
  return {
    contextWindow: window,
    promptTokens: Math.max(MIN_PROMPT_TOKENS, window - bufferTokens - reservedOutputTokens),
    reservedOutputTokens,
    bufferTokens,
  };
}

/** Characters of the complete request: system prompt, tools, and messages. */
export function estimateRequestChars(
  system: string,
  messages: readonly LLMMessage[],
  tools: readonly LLMToolDefinition[],
): number {
  return system.length + estimateMessagesChars(messages) + JSON.stringify(tools).length;
}

export function estimateTokens(chars: number, charsPerToken = DEFAULT_CHARS_PER_TOKEN): number {
  const ratio = Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, charsPerToken));
  return Math.ceil(Math.max(0, chars) / ratio);
}

/** Convert a token budget back to the character budget used by `compactMessages`. */
export function tokensToChars(tokens: number, charsPerToken = DEFAULT_CHARS_PER_TOKEN): number {
  const ratio = Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, charsPerToken));
  return Math.max(0, Math.floor(tokens * ratio));
}

/**
 * The provider reports the exact prompt size in `inputTokens`. Compare it with
 * the estimate used for that request and keep the ratio inside a sane range so
 * one odd report (a cache write, a provider that counts differently) cannot
 * move the compaction point to an extreme.
 */
export function calibrateCharsPerToken(
  estimatedChars: number,
  inputTokens: number,
  previous = DEFAULT_CHARS_PER_TOKEN,
): number {
  if (estimatedChars <= 0 || inputTokens <= 0) return previous;
  return Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, estimatedChars / inputTokens));
}
