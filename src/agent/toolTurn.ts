import { createHash } from 'node:crypto';
import type { LLMContentBlock, LLMToolUseBlock } from '../llm/types.js';
import {
  DEFAULT_MAX_TOOL_RESULT_CHARS,
  toolResultForModel,
  type ToolResult,
} from '../tools/executor.js';
import type { TaskPlan, TaskRecord } from '../core/types.js';
import { mapLimit } from '../util/mapLimit.js';
import type { ActivityRecorder } from './activity.js';
import type { AgentRuntime } from './runtime.js';
import type { RunTaskOptions } from './types.js';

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
      break;
    }
    const toolUse = toolUses[index]!;
    if (
      engine.planFirst &&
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
