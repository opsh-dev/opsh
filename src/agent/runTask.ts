import { createHash } from 'node:crypto';
import type { LLMContentBlock, LLMMessage, LLMResponse, LLMToolUseBlock, LLMUsage } from '../llm/types.js';
import { LLMError, describeFailure } from '../llm/errors.js';
import { debugLog } from '../llm/http.js';
import { policyFromConfig, runModelCall } from '../llm/retry.js';
import { toolsForMode } from '../tools/definitions.js';
import {
  DEFAULT_MAX_TOOL_RESULT_CHARS,
  toolResultForModel,
  type ToolResult,
} from '../tools/executor.js';
import { newTaskId } from './taskId.js';
import { detectionFailureMessage } from '../core/targetRuntime.js';
import { UserError } from '../util/errors.js';
import { mapLimit } from '../util/mapLimit.js';
import type { TaskActivity, TaskPlan, TaskRecord } from '../core/types.js';
import {
  checkpointText,
  compactMessages,
  DEFAULT_MAX_CONTEXT_CHARS,
  estimateMessagesChars,
  hasSummarizableContent,
  splitForSummaryByChars,
} from './compaction.js';
import {
  calibrateCharsPerToken,
  DEFAULT_CHARS_PER_TOKEN,
  estimateTokens,
  MIN_PROMPT_TOKENS,
  promptBudget,
  tokensToChars,
} from './tokens.js';
import { summarizeHistory } from './summarize.js';
import type { AgentRuntime } from './runtime.js';
import { buildSystemPrompt } from './systemPrompt.js';
import type { RunTaskOptions } from './types.js';

/** A single context overflow may need one compaction; allow a second for a poor estimate. */
const MAX_OVERFLOW_RECOVERIES = 2;

/** Default recent history kept verbatim beside a checkpoint, in tokens. */
const DEFAULT_COMPACTION_KEEP_TOKENS = 15_000;
/** Start writing a summary this far before the context ceiling. */
const PRECOMPUTE_LEAD_TOKENS = 60_000;
const MAX_PRECOMPUTE_FAILURES = 2;

/** Continue a response cut off by the output limit. */
const MAX_OUTPUT_CONTINUATIONS = 2;
const CONTINUE_AFTER_OUTPUT_LIMIT =
  'Your last response hit the output token limit. Do not apologize, recap, or repeat yourself. Continue exactly where you stopped, in smaller pieces if needed.';

function outputLimited(stopReason: string | null): boolean {
  if (!stopReason) return false;
  const reason = stopReason.toLowerCase();
  return reason === 'max_tokens' || reason === 'length' || reason === 'max_output_tokens';
}

function joinContinuation(first: string, next: string): string {
  if (!first) return next;
  if (!next) return first;
  return /[\s]$/.test(first) || /^[\s]/.test(next) ? `${first}${next}` : `${first} ${next}`;
}

/** Read-only tools that can safely run together in one model round. */
const PARALLEL_READ_TOOLS = new Set(['read_file', 'list_files', 'glob', 'grep']);

/** Tools that change a target and therefore need an approved plan on multi-host tasks. */
const MUTATING_TOOLS = new Set([
  'run_command',
  'write_file',
  'edit_file',
  'delete_file',
  'move_file',
  'mkdir',
]);

/** A multi-host plan gate applies to remote mutations, not local workspace work. */
function isRemoteMutation(name: string, input: Record<string, unknown>): boolean {
  if (!MUTATING_TOOLS.has(name)) return false;
  if (input.scope === 'local') return false;
  return input.scope === 'remote' || Array.isArray(input.hosts);
}

/** Bound reasoning/narrative kept for the restored transcript. */
const MAX_ACTIVITY_TEXT = 2_000;
const MAX_ACTIVITY_STEPS = 50;

/** Sent with no tools on the configured final step so the task ends with a report. */
const FINAL_STEP_PROMPT =
  'This is the last model step for this task: tools will not run. Reply with what you did, what remains, and the next steps.';

function textFrom(content: LLMContentBlock[]): string {
  return content
    .filter((block): block is Extract<LLMContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

export async function runTask(runtime: AgentRuntime, run: RunTaskOptions): Promise<TaskRecord> {
  const { options } = runtime;
  const provider = runtime.provider;
  if (!provider) {
    throw new UserError(
      'opsh: no LLM provider is configured. Add a model under llm.models and select it with /models, or use /run for a direct command.',
    );
  }
  const onEvent = run.onEvent;
  const task: TaskRecord = {
    id: newTaskId(),
    prompt: options.redactor.redact(run.prompt),
    ...(run.mentions && run.mentions.length > 0 ? { mentions: run.mentions } : {}),
    targetExpression: run.targetExpression,
    targetHosts: run.targetHosts,
    startedAt: new Date().toISOString(),
    mode: options.approvals.getMode(),
    commandResults: [],
    toolCalls: [],
    iterations: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'running',
  };
  runtime.currentTask = task;
  runtime.currentOnEvent = onEvent;
  const activity: TaskActivity[] = [];
  task.activity = activity;
  let thinkingBuffer = '';
  let thinkingStartedAt: number | undefined;
  let thinkingDuration: number | undefined;
  let assistantBuffer = '';
  options.approvals.resetTask(task.id);
  runtime.readOnly = options.approvals.getMode() === 'plan';
  runtime.emit({ type: 'task-start', task });

  const targetSet = new Set(run.targetHosts);
  const hasTargets = run.targetHosts.length > 0;
  const abort = new AbortController();
  const onAbort = (): void => abort.abort();
  run.signal?.addEventListener('abort', onAbort, { once: true });
  const signal = abort.signal;

  if (!hasTargets && !run.workspace) {
    task.status = 'failed';
    task.summary = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
    return runtime.finish(task, signal, run.signal, onAbort);
  }

  try {
    if (hasTargets) {
      const detection = await options.targets.prepare(
        run.targetHosts,
        { taskId: task.id, prompt: task.prompt },
        signal,
      );
      const connectedCount = run.targetHosts.filter(
        (name) => options.targets.status(name) === 'connected',
      ).length;
      if (connectedCount === 0) {
        task.status = 'cancelled';
        task.summary =
          'All hosts in the target set are disconnected. Nothing was executed. Connect hosts from /hosts, then retry.';
        return runtime.finish(task, signal, run.signal, onAbort);
      }
      if (detection.unresolved.length > 0) {
        task.status = 'failed';
        task.summary = detectionFailureMessage(detection.unresolved);
        runtime.emit({ type: 'error', message: task.summary });
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }
    if (hasTargets && options.confirmMultiHost && run.targetHosts.length > options.confirmThreshold) {
      const confirmation = await options.approvals.confirmTargetSet(
        task.id,
        run.targetHosts,
        run.targetExpression,
        signal,
      );
      if (!confirmation.approved) {
        task.status = 'cancelled';
        task.summary = `Target set was not approved: ${confirmation.reason ?? 'denied'}`;
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }

    const system = buildSystemPrompt({
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      targets: options.targets,
      planFirst: options.planFirst,
      readOnly: runtime.readOnly,
      ...(run.workspace ? { workspaceRoot: run.workspace.root } : {}),
    });

    const userContent: LLMContentBlock[] = [
      {
        type: 'text',
        text: options.redactor.redact(run.prompt),
      },
    ];
    let messages: LLMMessage[] = [
      ...runtime.contextMessages(),
      { role: 'user', content: userContent },
    ];
    let finalSummary: string | undefined;
    let planApproved = false;
    let lastText = '';
    const retryPolicy = policyFromConfig(options.llmRetry);
    const tools = toolsForMode(runtime.readOnly, Boolean(run.workspace), hasTargets);
    const toolsChars = JSON.stringify(tools).length;
    const contextBudget = options.contextWindow
      ? promptBudget(options.contextWindow, options.maxTokens)
      : undefined;
    let charsPerToken = DEFAULT_CHARS_PER_TOKEN;
    let overflowRecoveries = 0;
    let outputContinuations = 0;
    let continuedText = '';
    type SummaryResult = Awaited<ReturnType<typeof summarizeHistory>>;
    let precomputed:
      | {
          promise: Promise<SummaryResult>;
          olderCount: number;
          lastOlder?: LLMMessage;
        }
      | undefined;
    let precomputeFailures = 0;

    const recordUsage = (usage: LLMUsage, primary = true, emit = true): void => {
      task.usage.inputTokens += usage.inputTokens;
      task.usage.outputTokens += usage.outputTokens;
      if (usage.cacheReadTokens) {
        task.usage.cacheReadTokens = (task.usage.cacheReadTokens ?? 0) + usage.cacheReadTokens;
      }
      if (usage.cacheWriteTokens) {
        task.usage.cacheWriteTokens = (task.usage.cacheWriteTokens ?? 0) + usage.cacheWriteTokens;
      }
      const cacheRead = usage.cacheReadTokens ?? 0;
      const cacheWrite = usage.cacheWriteTokens ?? 0;
      const uncachedInput = Math.max(0, usage.inputTokens - cacheRead - cacheWrite);
      const estimatedCost =
        (uncachedInput / 1_000_000) * runtime.inputCostPerMTok +
        (cacheRead / 1_000_000) * runtime.cacheReadCostPerMTok +
        (cacheWrite / 1_000_000) * runtime.cacheWriteCostPerMTok +
        (usage.outputTokens / 1_000_000) * runtime.outputCostPerMTok;
      task.usage.costUsd += usage.costUsd ?? estimatedCost;
      if (emit) {
        runtime.emit({
          type: 'usage',
          inputTokens: task.usage.inputTokens,
          outputTokens: task.usage.outputTokens,
          costUsd: task.usage.costUsd,
          ...(primary ? { contextTokens: usage.inputTokens } : {}),
          ...(task.usage.cacheReadTokens ? { cacheReadTokens: task.usage.cacheReadTokens } : {}),
          ...(task.usage.cacheWriteTokens ? { cacheWriteTokens: task.usage.cacheWriteTokens } : {}),
        });
      }
    };

    const measureChars = (history: readonly LLMMessage[]): number =>
      system.length + toolsChars + estimateMessagesChars(history);

    const keepChars = (targetTokens: number): number => {
      const requested = options.compactionKeepTokens ?? DEFAULT_COMPACTION_KEEP_TOKENS;
      // On a small window, keeping the full 15k default would prevent compaction
      // from creating any room. Cap the tail to a share of the prompt budget.
      const capped = Math.min(
        requested,
        Math.max(1_024, Math.floor(targetTokens * 0.25)),
      );
      return tokensToChars(capped, charsPerToken);
    };

    const summaryCharsFor = (targetTokens: number): number =>
      Math.max(2_000, Math.floor(tokensToChars(targetTokens, charsPerToken) * 0.6));

    const summaryLimitFor = (targetTokens: number): number =>
      Math.max(2_000, Math.floor(tokensToChars(targetTokens, charsPerToken) * 0.5));

    const summaryMaxTokensFor = (targetTokens: number): number =>
      Math.max(128, Math.min(options.maxTokens, Math.floor(targetTokens / 4)));

    const summarySource = (
      older: readonly LLMMessage[],
      targetTokens: number,
    ): LLMMessage[] =>
      compactMessages(older, {
        maxChars: summaryCharsFor(targetTokens),
        keepRecentToolResults: 0,
        excerptChars: 2_000,
        clipOpeningPrompt: true,
      });

    const summaryCandidate = (
      summary: { text: string },
      tail: readonly LLMMessage[],
      targetTokens: number,
    ): LLMMessage[] => {
      const limit = summaryLimitFor(targetTokens);
      const text =
        summary.text.length > limit
          ? `${summary.text.slice(0, limit)}\n[summary truncated]`
          : summary.text;
      return [
        { role: 'user', content: [{ type: 'text', text: checkpointText(text) }] },
        ...tail,
      ];
    };

    /**
     * Start writing a checkpoint while the next model call runs. The summary is
     * only swapped in if it still covers the same older prefix and the live
     * tail has not outgrown its budget.
     */
    const startPrecompute = (): void => {
      if (!contextBudget || precomputed || precomputeFailures >= MAX_PRECOMPUTE_FAILURES) return;
      const beforeTokens = estimateTokens(measureChars(messages), charsPerToken);
      const lead = Math.min(
        PRECOMPUTE_LEAD_TOKENS,
        Math.max(1_024, Math.floor(contextBudget.promptTokens * 0.1)),
      );
      if (beforeTokens < contextBudget.promptTokens - lead) return;
      const split = splitForSummaryByChars(
        messages,
        keepChars(contextBudget.promptTokens),
      );
      if (!split || !hasSummarizableContent(split.older)) return;
      const lastOlder = split.older[split.older.length - 1];
      const promise = summarizeHistory({
        provider,
        messages: summarySource(split.older, contextBudget.promptTokens),
        signal,
        policy: retryPolicy,
        maxTokens: summaryMaxTokensFor(contextBudget.promptTokens),
        redactor: options.redactor,
      })
        .then((summary) => {
          if (summary) recordUsage(summary.usage, false, task.status === 'running');
          return summary;
        })
        .catch(() => undefined);
      precomputed = {
        promise,
        olderCount: split.older.length,
        ...(lastOlder ? { lastOlder } : {}),
      };
      debugLog('context-precompute', {
        iteration: task.iterations,
        older: split.older.length,
        tail: split.tail.length,
      });
    };

    /**
     * Fit the history into the model window. With no known window this keeps
     * the configurable character budget. With a window it summarizes older
     * turns into a checkpoint and keeps the newest turns verbatim, falling back
     * to deterministic clipping if the summary cannot be produced.
     */
    const compactContext = async (aggressive: boolean): Promise<boolean> => {
      const beforeChars = measureChars(messages);
      const beforeTokens = estimateTokens(beforeChars, charsPerToken);

      if (!contextBudget) {
        const maxChars = options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;
        if (!aggressive && estimateMessagesChars(messages) <= maxChars) return false;
        const next = compactMessages(messages, {
          maxChars: aggressive ? Math.max(200, Math.floor(maxChars / 2)) : maxChars,
          ...(aggressive ? { clipOpeningPrompt: true, keepRecentToolResults: 0 } : {}),
        });
        const changed = estimateMessagesChars(next) < estimateMessagesChars(messages);
        messages = next;
        if (changed) {
          debugLog('context-compacted', {
            iteration: task.iterations,
            beforeChars,
            afterChars: measureChars(messages),
            messages: messages.length,
            aggressive,
          });
        }
        return changed;
      }

      const targetTokens = aggressive
        ? Math.max(MIN_PROMPT_TOKENS, Math.floor(contextBudget.promptTokens / 2))
        : contextBudget.promptTokens;
      if (!aggressive && beforeTokens <= targetTokens) return false;

      if (precomputed) {
        const held = precomputed;
        precomputed = undefined;
        const summary = await held.promise;
        if (
          summary &&
          held.lastOlder &&
          held.olderCount <= messages.length &&
          messages[held.olderCount - 1] === held.lastOlder
        ) {
          const tail = messages.slice(held.olderCount);
          const tailLimit = tokensToChars(
            Math.floor(contextBudget.promptTokens * 0.4),
            charsPerToken,
          );
          if (estimateMessagesChars(tail) <= tailLimit) {
            const candidate = summaryCandidate(summary, tail, targetTokens);
            if (measureChars(candidate) < beforeChars) {
              messages = candidate;
              precomputeFailures = 0;
              runtime.emit({
                type: 'notice',
                message: `Context compacted from a background summary (${held.olderCount} earlier messages).`,
              });
              return true;
            }
          }
        }
        precomputeFailures++;
      }

      const split = splitForSummaryByChars(messages, keepChars(targetTokens));
      if (split && hasSummarizableContent(split.older)) {
        const summary = await summarizeHistory({
          provider,
          messages: summarySource(split.older, targetTokens),
          signal,
          policy: retryPolicy,
          maxTokens: summaryMaxTokensFor(targetTokens),
          redactor: options.redactor,
        });
        if (summary) {
          recordUsage(summary.usage, false);
          const candidate = summaryCandidate(summary, split.tail, targetTokens);
          // A summary that is larger than what it replaces is not progress.
          if (measureChars(candidate) < beforeChars) {
            messages = candidate;
            precomputeFailures = 0;
            runtime.emit({
              type: 'notice',
              message: `Context compacted: summarized ${split.older.length} earlier message${
                split.older.length === 1 ? '' : 's'
              } to fit the model window.`,
            });
          }
        }
      }

      if (aggressive || estimateTokens(measureChars(messages), charsPerToken) > targetTokens) {
        // `compactMessages` counts only messages; subtract the fixed system and
        // tool-schema overhead from the request budget first.
        const overheadChars = system.length + toolsChars;
        messages = compactMessages(messages, {
          maxChars: Math.max(
            200,
            Math.floor(tokensToChars(targetTokens, charsPerToken) * 0.9) - overheadChars,
          ),
          keepRecentToolResults: aggressive ? 0 : 1,
          ...(aggressive ? { clipOpeningPrompt: true } : {}),
        });
      }

      const afterChars = measureChars(messages);
      const changed = afterChars < beforeChars;
      if (changed) precomputeFailures = 0;
      debugLog('context-compact', {
        iteration: task.iterations,
        aggressive,
        beforeChars,
        afterChars,
        beforeTokens,
        targetTokens,
        budgetTokens: contextBudget.promptTokens,
        messages: messages.length,
        changed,
      });
      return changed;
    };

    while (options.maxToolIterations === 0 || task.iterations < options.maxToolIterations) {
      if (signal.aborted) {
        task.status = 'cancelled';
        task.summary = 'Task cancelled by the operator.';
        break;
      }
      task.iterations++;
      const lastStep =
        options.maxToolIterations > 0 && task.iterations >= options.maxToolIterations;
      if (lastStep) {
        messages.push({
          role: 'user',
          content: [{ type: 'text', text: FINAL_STEP_PROMPT }],
        });
        runtime.emit({
          type: 'notice',
          message: `Tool-call limit reached (${options.maxToolIterations}); asking the model to wrap up.`,
        });
      }
      const compacted = await compactContext(false);
      if (!compacted && !lastStep) startPrecompute();
      const response = await (async (): Promise<LLMResponse> => {
        for (;;) {
          const requestChars = measureChars(messages);
          let streamedOutput = false;
          try {
            const result = await runModelCall({
              provider,
              request: {
                system,
                messages,
                tools: lastStep ? [] : tools,
                maxTokens: options.maxTokens,
                temperature: options.temperature,
                ...(runtime.reasoningEffort ? { reasoningEffort: runtime.reasoningEffort } : {}),
              },
              signal,
              policy: retryPolicy,
              onEvent: (streamEvent) => {
                streamedOutput = true;
                if (streamEvent.type === 'text-delta') {
                  const safeText = options.redactor.redact(streamEvent.text);
                  if (
                    thinkingBuffer &&
                    thinkingDuration === undefined &&
                    thinkingStartedAt !== undefined
                  ) {
                    thinkingDuration = Math.max(0, Date.now() - thinkingStartedAt);
                  }
                  lastText += safeText;
                  assistantBuffer += safeText;
                  runtime.emit({ type: 'assistant-text', text: safeText });
                } else if (streamEvent.type === 'thinking-delta') {
                  const safeThinking = options.redactor.redact(streamEvent.text);
                  if (!thinkingBuffer.trim()) {
                    thinkingStartedAt = Date.now();
                    thinkingDuration = undefined;
                  }
                  thinkingBuffer += safeThinking;
                  runtime.emit({
                    type: 'thinking-text',
                    text: safeThinking,
                  });
                }
              },
              onRetry: (info) => {
                const message = options.redactor.redact(info.message);
                const record = {
                  attempt: info.attempt,
                  delayMs: info.delayMs,
                  at: new Date(info.retryAt).toISOString(),
                  kind: info.error.kind,
                  message,
                };
                task.retries = [...(task.retries ?? []), record];
                runtime.emit({
                  type: 'llm-retry',
                  provider: info.error.provider,
                  model: info.error.model,
                  attempt: info.attempt,
                  maxAttempts: info.maxAttempts,
                  delayMs: info.delayMs,
                  retryAt: info.retryAt,
                  kind: info.error.kind,
                  ...(info.error.status !== undefined ? { status: info.error.status } : {}),
                  message,
                });
              },
            });
            charsPerToken = calibrateCharsPerToken(
              requestChars,
              result.usage.inputTokens,
              charsPerToken,
            );
            return result;
          } catch (caught) {
            const overflow =
              caught instanceof LLMError && caught.kind === 'context_overflow';
            // Replaying a turn that already reached the transcript would
            // duplicate it; only recover a request that produced no output.
            if (
              !overflow ||
              streamedOutput ||
              signal.aborted ||
              overflowRecoveries >= MAX_OVERFLOW_RECOVERIES
            ) {
              throw caught;
            }
            overflowRecoveries++;
            const changed = await compactContext(true);
            if (!changed) throw caught;
            runtime.emit({
              type: 'notice',
              message: `Context overflow: compacted the conversation and retrying (${overflowRecoveries}/${MAX_OVERFLOW_RECOVERIES}).`,
            });
          }
        }
      })();

      recordUsage(response.usage);
      if (options.maxCostUsd > 0 && task.usage.costUsd > options.maxCostUsd) {
        throw new UserError(`opsh: task cost cap reached ($${task.usage.costUsd.toFixed(4)} > $${options.maxCostUsd}).`);
      }

      const assistantText = options.redactor.redact(textFrom(response.content));
      if (assistantText) lastText = assistantText;
      const safeAssistantContent: LLMContentBlock[] = response.content.map((block) => {
        if (block.type === 'text') return { type: 'text', text: options.redactor.redact(block.text) };
        if (block.type === 'tool_use') {
          return { ...block, input: options.redactor.redactObject(block.input) };
        }
        // Thinking blocks carry provider signatures. Do not alter them; they
        // are not persisted in task history, only passed back to the model.
        return block;
      });
      messages.push({ role: 'assistant', content: safeAssistantContent });
      const toolUses = response.content.filter((block): block is LLMToolUseBlock => block.type === 'tool_use');
      const addActivity = (kind: 'thinking' | 'assistant', text: string, durationMs?: number): void => {
        const clean = text.trim();
        if (!clean || activity.length >= MAX_ACTIVITY_STEPS) return;
        activity.push({
          kind,
          text: clean.slice(0, MAX_ACTIVITY_TEXT),
          ...(kind === 'thinking' && durationMs !== undefined ? { durationMs } : {}),
        });
      };
      if (thinkingBuffer.trim()) {
        const duration =
          thinkingDuration ??
          (thinkingStartedAt !== undefined
            ? Math.max(0, Date.now() - thinkingStartedAt)
            : undefined);
        addActivity('thinking', thinkingBuffer, duration);
      }
      if (toolUses.length > 0 && assistantBuffer.trim()) addActivity('assistant', assistantBuffer);
      thinkingBuffer = '';
      thinkingStartedAt = undefined;
      thinkingDuration = undefined;
      assistantBuffer = '';
      if (lastStep) {
        finalSummary = assistantText || lastText || 'Stopped at the configured tool-call limit.';
        break;
      }
      if (toolUses.length > 0) {
        for (const toolUse of toolUses) {
          if (activity.length >= MAX_ACTIVITY_STEPS) break;
          activity.push({ kind: 'tool', callId: toolUse.id });
        }
      }
      if (toolUses.length === 0) {
        if (outputLimited(response.stopReason)) {
          continuedText = joinContinuation(continuedText, assistantText);
          if (outputContinuations < MAX_OUTPUT_CONTINUATIONS) {
            outputContinuations++;
            messages.push({
              role: 'user',
              content: [{ type: 'text', text: CONTINUE_AFTER_OUTPUT_LIMIT }],
            });
            if (continuedText && !/[\s]$/.test(continuedText)) {
              // Keep the live assistant block readable across the boundary.
              runtime.emit({ type: 'assistant-text', text: ' ' });
            }
            runtime.emit({
              type: 'notice',
              message: `Output limit reached; continuing (${outputContinuations}/${MAX_OUTPUT_CONTINUATIONS}).`,
            });
            continue;
          }
          runtime.emit({
            type: 'notice',
            message: 'Output limit reached again; the final answer may be incomplete.',
          });
          finalSummary = continuedText || lastText || 'Task complete.';
          break;
        }
        finalSummary =
          joinContinuation(continuedText, assistantText) || lastText || 'Task complete.';
        break;
      }

      const toolResults: LLMContentBlock[] = [];
      let shouldStop = false;
      const toolConcurrency = Math.max(
        1,
        Math.min(8, runtime.options.executor.options.config.concurrency),
      );

      const runOne = async (toolUse: LLMToolUseBlock): Promise<ToolResult> => {
        if (signal.aborted) {
          return {
            tool: toolUse.name,
            ok: false,
            summary: 'Cancelled by operator before execution.',
            results: [],
          };
        }
        try {
          return await runtime.executeTool(toolUse, task, targetSet, run, signal);
        } catch (error) {
          const message = options.redactor.redact(
            error instanceof Error ? error.message : String(error),
          );
          return { tool: toolUse.name, ok: false, summary: message, results: [] };
        }
      };

      const record = (toolUse: LLMToolUseBlock, result: ToolResult): void => {
        task.toolCalls.push({
          id: toolUse.id,
          name: toolUse.name,
          input: options.redactor.redactObject(toolUse.input),
          result,
        });
        runtime.emit({ type: 'task-checkpoint', task });
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          tool_name: toolUse.name,
          content: toolResultForModel(
            result,
            options.redactor,
            options.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS,
          ),
          ...(result.ok ? {} : { is_error: true }),
        });
      };

      for (let index = 0; index < toolUses.length; ) {
        if (signal.aborted) {
          shouldStop = true;
          break;
        }
        const toolUse = toolUses[index]!;
        if (
          options.planFirst &&
          run.targetHosts.length > 1 &&
          !planApproved &&
          isRemoteMutation(toolUse.name, toolUse.input)
        ) {
          toolResults.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            tool_name: toolUse.name,
            content:
              'BLOCKED: a plan is required before running or writing on a multi-host target. Call propose_plan first.',
            is_error: true,
          });
          index++;
          continue;
        }

        if (PARALLEL_READ_TOOLS.has(toolUse.name)) {
          const group: LLMToolUseBlock[] = [];
          let cursor = index;
          while (cursor < toolUses.length && PARALLEL_READ_TOOLS.has(toolUses[cursor]!.name)) {
            group.push(toolUses[cursor]!);
            cursor++;
          }
          const results = await mapLimit(group, toolConcurrency, runOne);
          for (let offset = 0; offset < group.length; offset++) {
            record(group[offset]!, results[offset]!);
          }
          index = cursor;
          if (signal.aborted) shouldStop = true;
          continue;
        }

        const result = await runOne(toolUse);
        record(toolUse, result);
        if (toolUse.name === 'propose_plan') {
          const plan = (result.data as { plan?: TaskPlan } | undefined)?.plan;
          if (plan?.status === 'approved' || plan?.status === 'edited') planApproved = true;
          if (plan?.status === 'rejected') {
            task.plan = plan;
            task.planHash = createHash('sha256').update(plan.text, 'utf8').digest('hex');
            task.status = 'cancelled';
            task.summary = 'Plan rejected by the operator.';
            shouldStop = true;
            break;
          }
          if (plan) {
            task.plan = plan;
            task.planHash = createHash('sha256').update(plan.text, 'utf8').digest('hex');
          }
        }
        if (toolUse.name === 'summarize' && result.ok) {
          finalSummary = result.summary;
          shouldStop = true;
          break;
        }
        index++;
      }
      if (shouldStop) break;
      messages.push({ role: 'user', content: toolResults });
    }

    if (task.status === 'running') {
      task.status = signal.aborted ? 'cancelled' : 'completed';
      task.summary = signal.aborted ? 'Task cancelled by the operator.' : finalSummary ?? lastText ?? 'Task complete.';
      task.endedAt = new Date().toISOString();
    }
  } catch (error) {
    task.status = signal.aborted ? 'cancelled' : 'failed';
    task.endedAt = new Date().toISOString();
    task.summary = signal.aborted
      ? 'Task cancelled by the operator.'
      : options.redactor.redact(
          error instanceof LLMError
            ? describeFailure(error)
            : error instanceof Error
              ? error.message
              : String(error),
        );
    // Cancellation is already rendered by the task-end summary. Emitting an
    // error here would show the same sentence twice.
    if (!signal.aborted) runtime.emit({ type: 'error', message: task.summary });
  }

  // A cancelled turn stops the runs it owns before the result is finalised, so
  // a command cannot outlive the task that asked for it.
  if (signal.aborted) runtime.options.executor.runs.stopTask(task.id, 'cancelled');

  return runtime.finish(task, signal, run.signal, onAbort);
}
