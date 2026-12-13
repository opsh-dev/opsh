import type { LLMMessage, LLMProvider, LLMUsage } from '../llm/types.js';
import type { LLMRetryPolicy } from '../llm/retry.js';
import { debugLog } from '../llm/http.js';
import type { Redactor } from '../safety/redaction.js';
import {
  checkpointText,
  compactMessages,
  DEFAULT_MAX_CONTEXT_CHARS,
  estimateMessagesChars,
  hasSummarizableContent,
  splitForSummaryByChars,
} from './compaction.js';
import { summarizeHistory } from './summarize.js';
import {
  calibrateCharsPerToken,
  DEFAULT_CHARS_PER_TOKEN,
  estimateTokens,
  MIN_PROMPT_TOKENS,
  promptBudget,
  tokensToChars,
  type PromptBudget,
} from './tokens.js';
import type { AgentEvent } from './types.js';

/** Default recent history kept verbatim beside a checkpoint, in tokens. */
const DEFAULT_COMPACTION_KEEP_TOKENS = 15_000;
/** Start writing a summary this far before the context ceiling. */
const PRECOMPUTE_LEAD_TOKENS = 60_000;
const MAX_PRECOMPUTE_FAILURES = 2;

type SummaryResult = Awaited<ReturnType<typeof summarizeHistory>>;

interface Precomputed {
  promise: Promise<SummaryResult>;
  olderCount: number;
  lastOlder?: LLMMessage;
}

export interface TaskContextOptions {
  /** System prompt, counted against the request budget on every call. */
  system: string;
  /** Serialized tool schema length, counted against the request budget. */
  toolsChars: number;
  /** Initial user/context messages; the class owns the array from here. */
  messages: LLMMessage[];
  provider: LLMProvider;
  signal: AbortSignal;
  policy: LLMRetryPolicy;
  redactor: Redactor;
  emit: (event: AgentEvent) => void;
  /** Record summary usage without overwriting the prompt-context figure. */
  onUsage: (usage: LLMUsage, primary?: boolean, emit?: boolean) => void;
  /** Whether the task is still running, for background summary emissions. */
  isRunning: () => boolean;
  contextWindow?: number;
  maxTokens: number;
  maxContextChars?: number;
  compactionKeepTokens?: number;
}

/**
 * Owns the live model history for one task: the message array, the calibrated
 * characters-per-token ratio, the bounded-time precomputed summary, and the
 * compaction/overflow rules.
 *
 * `runTask` appends messages; this class decides when the history no longer
 * fits and swaps in a checkpoint while keeping the newest turns verbatim.
 */
export class TaskContext {
  private current: LLMMessage[];
  private charsPerToken = DEFAULT_CHARS_PER_TOKEN;
  private precomputed?: Precomputed;
  private precomputeFailures = 0;
  private readonly budget?: PromptBudget;
  private readonly options: TaskContextOptions;

  constructor(options: TaskContextOptions) {
    this.options = options;
    this.current = options.messages;
    this.budget = options.contextWindow
      ? promptBudget(options.contextWindow, options.maxTokens)
      : undefined;
  }

  get messages(): LLMMessage[] {
    return this.current;
  }

  append(message: LLMMessage): void {
    this.current.push(message);
  }

  /** Characters of the complete request: system, tool schema, and messages. */
  measureRequest(history: readonly LLMMessage[] = this.current): number {
    return this.options.system.length + this.options.toolsChars + estimateMessagesChars(history);
  }

  /** Correct the token estimate from the provider's reported prompt size. */
  calibrate(estimatedChars: number, inputTokens: number): void {
    this.charsPerToken = calibrateCharsPerToken(estimatedChars, inputTokens, this.charsPerToken);
  }

  /**
   * Fit the history before a model call. When it already fits, start writing a
   * background summary so a later call can swap it in without waiting.
   */
  async prepareForCall(lastStep: boolean): Promise<void> {
    const compacted = await this.compact(false);
    if (!compacted && !lastStep) this.startPrecompute();
  }

  /** Aggressively shrink after a provider context-overflow rejection. */
  recoverOverflow(): Promise<boolean> {
    return this.compact(true);
  }

  private keepChars(targetTokens: number): number {
    const requested = this.options.compactionKeepTokens ?? DEFAULT_COMPACTION_KEEP_TOKENS;
    // On a small window, keeping the full 15k default would prevent compaction
    // from creating any room. Cap the tail to a share of the prompt budget.
    const capped = Math.min(requested, Math.max(1_024, Math.floor(targetTokens * 0.25)));
    return tokensToChars(capped, this.charsPerToken);
  }

  private summaryCharsFor(targetTokens: number): number {
    return Math.max(2_000, Math.floor(tokensToChars(targetTokens, this.charsPerToken) * 0.6));
  }

  private summaryLimitFor(targetTokens: number): number {
    return Math.max(2_000, Math.floor(tokensToChars(targetTokens, this.charsPerToken) * 0.5));
  }

  private summaryMaxTokensFor(targetTokens: number): number {
    return Math.max(128, Math.min(this.options.maxTokens, Math.floor(targetTokens / 4)));
  }

  private summarySource(older: readonly LLMMessage[], targetTokens: number): LLMMessage[] {
    return compactMessages(older, {
      maxChars: this.summaryCharsFor(targetTokens),
      keepRecentToolResults: 0,
      excerptChars: 2_000,
      clipOpeningPrompt: true,
    });
  }

  private summaryCandidate(
    summary: { text: string },
    tail: readonly LLMMessage[],
    targetTokens: number,
  ): LLMMessage[] {
    const limit = this.summaryLimitFor(targetTokens);
    const text =
      summary.text.length > limit
        ? `${summary.text.slice(0, limit)}\n[summary truncated]`
        : summary.text;
    return [
      { role: 'user', content: [{ type: 'text', text: checkpointText(text) }] },
      ...tail,
    ];
  }

  /**
   * Start writing a checkpoint while the next model call runs. The summary is
   * only swapped in if it still covers the same older prefix and the live
   * tail has not outgrown its budget.
   */
  private startPrecompute(): void {
    if (!this.budget || this.precomputed || this.precomputeFailures >= MAX_PRECOMPUTE_FAILURES) return;
    const beforeTokens = estimateTokens(this.measureRequest(), this.charsPerToken);
    const lead = Math.min(
      PRECOMPUTE_LEAD_TOKENS,
      Math.max(1_024, Math.floor(this.budget.promptTokens * 0.1)),
    );
    if (beforeTokens < this.budget.promptTokens - lead) return;
    const split = splitForSummaryByChars(this.current, this.keepChars(this.budget.promptTokens));
    if (!split || !hasSummarizableContent(split.older)) return;
    const lastOlder = split.older[split.older.length - 1];
    const promise = summarizeHistory({
      provider: this.options.provider,
      messages: this.summarySource(split.older, this.budget.promptTokens),
      signal: this.options.signal,
      policy: this.options.policy,
      maxTokens: this.summaryMaxTokensFor(this.budget.promptTokens),
      redactor: this.options.redactor,
    })
      .then((summary) => {
        if (summary) this.options.onUsage(summary.usage, false, this.options.isRunning());
        return summary;
      })
      .catch(() => undefined);
    this.precomputed = {
      promise,
      olderCount: split.older.length,
      ...(lastOlder ? { lastOlder } : {}),
    };
    debugLog('context-precompute', {
      older: split.older.length,
      tail: split.tail.length,
    });
  }

  /**
   * Fit the history into the model window. With no known window this keeps the
   * configurable character budget. With a window it summarizes older turns
   * into a checkpoint and keeps the newest turns verbatim, falling back to
   * deterministic clipping if the summary cannot be produced.
   */
  private async compact(aggressive: boolean): Promise<boolean> {
    const beforeChars = this.measureRequest();
    const beforeTokens = estimateTokens(beforeChars, this.charsPerToken);

    if (!this.budget) {
      const maxChars = this.options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;
      if (!aggressive && estimateMessagesChars(this.current) <= maxChars) return false;
      const next = compactMessages(this.current, {
        maxChars: aggressive ? Math.max(200, Math.floor(maxChars / 2)) : maxChars,
        ...(aggressive ? { clipOpeningPrompt: true, keepRecentToolResults: 0 } : {}),
      });
      const changed = estimateMessagesChars(next) < estimateMessagesChars(this.current);
      this.current = next;
      if (changed) {
        debugLog('context-compacted', {
          beforeChars,
          afterChars: this.measureRequest(),
          messages: this.current.length,
          aggressive,
        });
      }
      return changed;
    }

    const targetTokens = aggressive
      ? Math.max(MIN_PROMPT_TOKENS, Math.floor(this.budget.promptTokens / 2))
      : this.budget.promptTokens;
    if (!aggressive && beforeTokens <= targetTokens) return false;

    if (this.precomputed) {
      const held = this.precomputed;
      this.precomputed = undefined;
      const summary = await held.promise;
      if (
        summary &&
        held.lastOlder &&
        held.olderCount <= this.current.length &&
        this.current[held.olderCount - 1] === held.lastOlder
      ) {
        const tail = this.current.slice(held.olderCount);
        const tailLimit = tokensToChars(
          Math.floor(this.budget.promptTokens * 0.4),
          this.charsPerToken,
        );
        if (estimateMessagesChars(tail) <= tailLimit) {
          const candidate = this.summaryCandidate(summary, tail, targetTokens);
          if (this.measureRequest(candidate) < beforeChars) {
            this.current = candidate;
            this.precomputeFailures = 0;
            this.options.emit({
              type: 'notice',
              message: `Context compacted from a background summary (${held.olderCount} earlier messages).`,
            });
            return true;
          }
        }
      }
      this.precomputeFailures++;
    }

    const split = splitForSummaryByChars(this.current, this.keepChars(targetTokens));
    if (split && hasSummarizableContent(split.older)) {
      const summary = await summarizeHistory({
        provider: this.options.provider,
        messages: this.summarySource(split.older, targetTokens),
        signal: this.options.signal,
        policy: this.options.policy,
        maxTokens: this.summaryMaxTokensFor(targetTokens),
        redactor: this.options.redactor,
      });
      if (summary) {
        this.options.onUsage(summary.usage, false);
        const candidate = this.summaryCandidate(summary, split.tail, targetTokens);
        // A summary that is larger than what it replaces is not progress.
        if (this.measureRequest(candidate) < beforeChars) {
          this.current = candidate;
          this.precomputeFailures = 0;
          this.options.emit({
            type: 'notice',
            message: `Context compacted: summarized ${split.older.length} earlier message${
              split.older.length === 1 ? '' : 's'
            } to fit the model window.`,
          });
        }
      }
    }

    if (aggressive || estimateTokens(this.measureRequest(), this.charsPerToken) > targetTokens) {
      // `compactMessages` counts only messages; subtract the fixed system and
      // tool-schema overhead from the request budget first.
      const overheadChars = this.options.system.length + this.options.toolsChars;
      this.current = compactMessages(this.current, {
        maxChars: Math.max(
          200,
          Math.floor(tokensToChars(targetTokens, this.charsPerToken) * 0.9) - overheadChars,
        ),
        keepRecentToolResults: aggressive ? 0 : 1,
        ...(aggressive ? { clipOpeningPrompt: true } : {}),
      });
    }

    const afterChars = this.measureRequest();
    const changed = afterChars < beforeChars;
    if (changed) this.precomputeFailures = 0;
    debugLog('context-compact', {
      aggressive,
      beforeChars,
      afterChars,
      beforeTokens,
      targetTokens,
      budgetTokens: this.budget.promptTokens,
      messages: this.current.length,
      changed,
    });
    return changed;
  }
}
