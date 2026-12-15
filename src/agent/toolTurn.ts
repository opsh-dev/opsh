import { createHash } from 'node:crypto';
import type { LLMContentBlock, LLMToolUseBlock } from '../llm/types.js';
import {
  DEFAULT_MAX_TOOL_RESULT_CHARS,
  toolResultForModel,
  type ToolResult,
} from '../tools/executor.js';
import type { TaskPlan, TaskRecord } from '../core/types.js';
import { isParallelTool } from '../tools/registry.js';
import { mapLimit } from '../util/mapLimit.js';
import type { ActivityRecorder } from './activity.js';
import type { AgentRuntime } from './runtime.js';
import type { RunTaskOptions } from './types.js';

export interface ToolTurnOptions {
  runtime: AgentRuntime;
  task: TaskRecord;
  toolUses: LLMToolUseBlock[];
  targetSet: Set<string>;
  run: RunTaskOptions;
  signal: AbortSignal;
  planApproved: boolean;
  activity: ActivityRecorder;
}

export interface ToolTurnResult {
  toolResults: LLMContentBlock[];
  /** The task should end without sending these results back to the model. */
  stop: boolean;
  finalSummary?: string;
  planApproved: boolean;
}

/**
 * Execute the tools requested by one model response.
 *
 * Read-only tools run together under the configured concurrency; a mutating
 * tool runs alone, in order. Multi-host remote mutations stay blocked until a
 * plan is approved. `propose_plan` and `summarize` can end the task here.
 */
export async function runToolTurn(options: ToolTurnOptions): Promise<ToolTurnResult> {
  const { runtime, task, toolUses, targetSet, run, signal, activity } = options;
  const { options: engine } = runtime;
  let planApproved = options.planApproved;
  let finalSummary: string | undefined;
  let stop = false;
  const toolResults: LLMContentBlock[] = [];

  for (const toolUse of toolUses) activity.tool(toolUse.id);

  const runOne = async (toolUse: LLMToolUseBlock): Promise<ToolResult> => {
    try {
      return await runtime.executeTool(toolUse, task, targetSet, run, signal, planApproved);
    } catch (error) {
      const message = engine.redactor.redact(
        error instanceof Error ? error.message : String(error),
      );
      return { tool: toolUse.name, ok: false, summary: message, results: [] };
    }
  };

  const record = (toolUse: LLMToolUseBlock, result: ToolResult): void => {
    task.toolCalls.push({
      id: toolUse.id,
      name: toolUse.name,
      input: engine.redactor.redactObject(toolUse.input),
      result,
    });
    runtime.emit({ type: 'task-checkpoint', task });
    toolResults.push({
      type: 'tool_result',
      tool_use_id: toolUse.id,
      tool_name: toolUse.name,
      content: toolResultForModel(
        result,
        engine.redactor,
        engine.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS,
      ),
      ...(result.ok ? {} : { is_error: true }),
    });
  };

  const toolConcurrency = Math.max(1, Math.min(8, engine.executor.options.config.concurrency));

  for (let index = 0; index < toolUses.length; ) {
    if (signal.aborted) {
      stop = true;
      // Settle every requested call, including those that never reach a
      // handler, so the transcript and task history stay paired.
      for (; index < toolUses.length; index++) {
        const pending = toolUses[index]!;
        const result = await runOne(pending);
        record(pending, result);
      }
      break;
    }
    const toolUse = toolUses[index]!;

    if (isParallelTool(toolUse.name)) {
      const group: LLMToolUseBlock[] = [];
      let cursor = index;
      while (cursor < toolUses.length && isParallelTool(toolUses[cursor]!.name)) {
        group.push(toolUses[cursor]!);
        cursor++;
      }
      const results = await mapLimit(group, toolConcurrency, runOne);
      for (let offset = 0; offset < group.length; offset++) {
        record(group[offset]!, results[offset]!);
      }
      index = cursor;
      if (signal.aborted) stop = true;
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
        stop = true;
        break;
      }
      if (plan) {
        task.plan = plan;
        task.planHash = createHash('sha256').update(plan.text, 'utf8').digest('hex');
      }
    }
    if (toolUse.name === 'summarize' && result.ok) {
      finalSummary = result.summary;
      stop = true;
      break;
    }
    index++;
  }

  return {
    toolResults,
    stop,
    planApproved,
    ...(finalSummary !== undefined ? { finalSummary } : {}),
  };
}
