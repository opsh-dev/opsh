import type { LLMToolUseBlock } from '../llm/types.js';
import type { TaskRecord, TodoItem } from '../core/types.js';
import type { ToolResult } from '../tools/executor.js';
import { toolEmitsEvents, toolSpec, toolStartSummary } from '../tools/registry.js';
import type { AgentRuntime } from './runtime.js';
import type { RunTaskOptions } from './types.js';

export function executeTool(
  runtime: AgentRuntime,
  toolUse: LLMToolUseBlock,
  task: TaskRecord,
  targetSet: Set<string>,
  run: RunTaskOptions,
  signal: AbortSignal,
): Promise<ToolResult> | ToolResult {
  const spec = toolSpec(toolUse.name);
  if (!spec) {
    return {
      tool: toolUse.name,
      ok: false,
      summary: `Unknown tool "${toolUse.name}".`,
      results: [],
    };
  }
  if (runtime.readOnly && spec.blockedInPlan) {
    return {
      tool: toolUse.name,
      ok: false,
      summary: `BLOCKED: this session is in plan mode. Switch to build mode to use ${toolUse.name}.`,
      results: [],
    };
  }
  const parsed = spec.parse(toolUse.input);
  if (!parsed.ok) {
    return {
      tool: toolUse.name,
      ok: false,
      // The repair text echoes the provided arguments; redact it before it
      // reaches the task history or the model.
      summary: runtime.options.redactor.redact(parsed.message),
      results: [],
    };
  }
  const executor = runtime.options.executor;
  if (!toolEmitsEvents(spec.name)) {
    executor.emit({
      type: 'tool-start',
      name: spec.name,
      summary: runtime.options.redactor.redact(toolStartSummary(spec.name, parsed.input)),
      hosts: [],
      callId: toolUse.id,
    });
  }
  const context = {
    taskId: task.id,
    callId: toolUse.id,
    prompt: run.prompt,
    targetExpression: run.targetExpression,
    targetHosts: run.targetHosts,
    targetSet,
    signal,
    ...(task.plan ? { plan: task.plan } : {}),
    ...(task.planHash ? { planHash: task.planHash } : {}),
    ...(run.workspace ? { workspace: run.workspace } : {}),
  };
  const finish = (result: ToolResult): ToolResult => {
    if (!toolEmitsEvents(spec.name)) {
      executor.emit({ type: 'tool-result', name: spec.name, result, callId: toolUse.id });
    }
    if (toolUse.name === 'update_todo' && Array.isArray(parsed.input.todos)) {
      task.todos = (parsed.input.todos as TodoItem[]).map((todo) => ({
        ...todo,
        content: runtime.options.redactor.redact(todo.content),
      }));
    }
    return result;
  };
  const result = spec.handler(executor, parsed.input, context);
  return result instanceof Promise ? result.then(finish) : finish(result);
}
