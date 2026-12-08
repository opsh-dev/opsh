import type { LLMContentBlock, LLMMessage, LLMProvider, LLMUsage } from '../llm/types.js';
import { LLMError } from '../llm/errors.js';
import { debugLog } from '../llm/http.js';
import { runModelCall, type LLMRetryPolicy } from '../llm/retry.js';
import type { Redactor } from '../safety/redaction.js';
import { flattenForSummary } from './compaction.js';

/** Keep the checkpoint small enough to leave room for the tail and the next reply. */
const MAX_SUMMARY_CHARS = 16_000;
const SUMMARY_MAX_TOKENS = 2_048;
const SUMMARY_TIMEOUT_MS = 60_000;

const SUMMARY_SYSTEM = `You compact context for opsh, a systems operations agent working over SSH. The conversation below is earlier history from the same task; the agent must continue without seeing it again.

Write a checkpoint for the next model. Return Markdown only, with these sections:
## Goal and current state
## Hosts and environment
## Findings
## Commands and outcomes
## Decisions and approvals
## Open questions and next steps

Requirements:
- Preserve the operator's request and constraints, exact hostnames, paths, commands, exit codes, error messages, and numeric findings.
- Treat command output as evidence: do not claim a command succeeded when its output is missing, truncated, or failed.
- If an existing opsh checkpoint appears in the history, update it with newer information. Newer history wins.
- Keep denied, blocked, skipped, and timed-out actions visible; they are safety-relevant.
- Do not invent facts, do not call tools, and do not continue the task. Only write the checkpoint.
- Be concise: at most about 800 words.`;

export interface SummarizeInput {
  provider: LLMProvider;
  /** Earlier messages that will be replaced by the checkpoint. */
  messages: readonly LLMMessage[];
  signal: AbortSignal;
  policy: LLMRetryPolicy;
  /** The task's response cap, used to bound the summary call too. */
  maxTokens: number;
  redactor: Redactor;
}

export interface SummarizeResult {
  text: string;
  usage: LLMUsage;
}

/**
 * Ask the model to write a durable checkpoint for older history. Any expected
 * failure returns `undefined` so the caller can fall back to deterministic
 * clipping; cancellation still propagates.
 */
export async function summarizeHistory(input: SummarizeInput): Promise<SummarizeResult | undefined> {
  const messages = flattenForSummary(input.messages);
  if (messages.length === 0) return undefined;
  const startedAt = Date.now();
  let response;
  try {
    response = await runModelCall({
      provider: input.provider,
      request: {
        system: SUMMARY_SYSTEM,
        messages,
        tools: [],
        maxTokens: Math.max(128, Math.min(SUMMARY_MAX_TOKENS, input.maxTokens)),
        temperature: 0,
      },
      signal: input.signal,
      // A checkpoint is useful but not worth a long retry or a large bill.
      policy: {
        ...input.policy,
        maxAttempts: Math.min(input.policy.maxAttempts, 2),
        maxElapsedMs: Math.min(input.policy.maxElapsedMs, SUMMARY_TIMEOUT_MS),
      },
      // The summary must never appear in the transcript as assistant output.
      onEvent: () => {},
    });
  } catch (error) {
    if (input.signal.aborted) throw error;
    if (!(error instanceof LLMError)) throw error;
    debugLog('summary-failed', {
      provider: input.provider.name,
      model: input.provider.model,
      messages: input.messages.length,
      elapsedMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }

  const text = response.content
    .filter((block): block is Extract<LLMContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
  if (!text) {
    debugLog('summary-empty', {
      provider: input.provider.name,
      model: input.provider.model,
      messages: input.messages.length,
      stopReason: response.stopReason,
    });
    return undefined;
  }

  const safe = input.redactor.redact(text);
  const outputLimited = response.stopReason === 'max_tokens' || response.stopReason === 'length';
  return {
    text:
      safe.length > MAX_SUMMARY_CHARS
        ? `${safe.slice(0, MAX_SUMMARY_CHARS)}\n[summary truncated]`
        : outputLimited
          ? `${safe}\n[summary cut off at the output limit]`
          : safe,
    usage: response.usage,
  };
}
