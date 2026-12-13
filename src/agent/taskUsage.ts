import type { LLMUsage } from '../llm/types.js';
import type { TaskRecord } from '../core/types.js';
import type { AgentRuntime } from './runtime.js';

/**
 * Add one model call's usage to the task, price it when the provider did not,
 * and emit the running totals.
 *
 * A summary call passes `primary: false` so its input size does not overwrite
 * the prompt-context figure shown for the task.
 */
export function recordUsage(
  runtime: AgentRuntime,
  task: TaskRecord,
  usage: LLMUsage,
  primary = true,
  emit = true,
): void {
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
}
