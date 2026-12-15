import type { LLMToolUseBlock } from '../llm/types.js';
import type { TaskRecord, TodoItem } from '../core/types.js';
import type { Redactor } from '../safety/redaction.js';
import type { ToolExecutor, ToolResult } from '../tools/executor.js';
import type { ToolContext } from '../tools/executor/types.js';
import { isPlanGatedTool, toolSpec, toolStartInfo, type ToolRisk } from '../tools/registry.js';
import type { AgentRuntime } from './runtime.js';
import type { RunTaskOptions } from './types.js';

/** A multi-host plan gate applies to remote mutations, not local workspace work. */
function isRemoteMutation(name: string, input: Record<string, unknown>): boolean {
  if (!isPlanGatedTool(name)) return false;
  if (input.scope === 'local') return false;
  return input.scope === 'remote' || Array.isArray(input.hosts);
}

function commandRisk(executor: ToolExecutor, input: Record<string, unknown>) {
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const classifier = executor.options?.classifier;
  if (!command || !classifier) return 'modifying' as const;
  const risk = classifier.classify(command).level;
  return input.sudo === true && risk === 'read-only' ? ('modifying' as const) : risk;
}

function startHosts(input: Record<string, unknown>, context: ToolContext): string[] {
  const hosts = Array.isArray(input.hosts)
    ? [...new Set(input.hosts.filter((host): host is string => typeof host === 'string' && host.trim().length > 0))]
    : [];
  if (hosts.length > 0) return hosts;
  if (input.scope === 'local') return ['local'];
  if (input.scope === undefined && context.workspace && context.targetHosts.length === 0) return ['local'];
  return [];
}

export interface ToolCallDescriptor {
  name: string;
  summary: string;
  hosts: string[];
  callId?: string;
  risk?: ToolRisk;
  detail?: string;
}

/** Build the live presentation metadata for one tool call. */
export function toolCallDescriptor(
  executor: ToolExecutor,
  name: string,
  input: Record<string, unknown>,
  context: ToolContext,
  callId?: string,
): ToolCallDescriptor {
  const info = toolStartInfo(name, input, name === 'run_command' ? commandRisk(executor, input) : undefined);
  return {
    name,
    summary: info.summary,
    hosts: startHosts(input, context),
    ...(callId ? { callId } : {}),
    ...(info.risk ? { risk: info.risk } : {}),
    ...(info.detail !== undefined ? { detail: info.detail } : {}),
  };
}

/**
 * Emit exactly one start/result pair for a tool call, including when the
 * handler fails or throws. The returned result is the settled result unless
 * the caller explicitly asks to rethrow after settlement.
 */
export async function settleToolCall(
  executor: ToolExecutor,
  redactor: Redactor,
  call: ToolCallDescriptor,
  work: () => Promise<ToolResult> | ToolResult,
  options: { rethrow?: boolean } = {},
): Promise<ToolResult> {
  const detail = call.detail !== undefined ? redactor.redact(call.detail) : undefined;
  executor.emit({
    type: 'tool-start',
    name: call.name,
    summary: redactor.redact(call.summary),
    hosts: call.hosts,
    ...(call.callId ? { callId: call.callId } : {}),
    ...(call.risk ? { risk: call.risk } : {}),
    ...(detail !== undefined ? { detail } : {}),
  });
  let result: ToolResult;
  try {
    result = await work();
  } catch (error) {
    const message = redactor.redact(error instanceof Error ? error.message : String(error));
    result = { tool: call.name, ok: false, summary: message, results: [] };
    if (options.rethrow) {
      result = {
        ...result,
        ...(call.risk ? { risk: call.risk } : {}),
        ...(detail !== undefined ? { detail } : {}),
        ...(call.hosts.length > 0 ? { hosts: call.hosts } : {}),
      };
      executor.emit({
        type: 'tool-result',
        name: call.name,
        result,
        ...(call.callId ? { callId: call.callId } : {}),
      });
      throw error;
    }
  }
  result = {
    ...result,
    ...(call.risk ? { risk: call.risk } : {}),
    ...(detail !== undefined ? { detail } : {}),
    ...(call.hosts.length > 0 ? { hosts: call.hosts } : {}),
  };
  executor.emit({
    type: 'tool-result',
    name: call.name,
    result,
    ...(call.callId ? { callId: call.callId } : {}),
  });
  return result;
}

export function executeTool(
  runtime: AgentRuntime,
  toolUse: LLMToolUseBlock,
  task: TaskRecord,
  targetSet: Set<string>,
  run: RunTaskOptions,
  signal: AbortSignal,
  planApproved = false,
): Promise<ToolResult> {
  const { options } = runtime;
  const executor = options.executor;
  const context: ToolContext = {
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
  const spec = toolSpec(toolUse.name);
  const input = toolUse.input ?? {};
  const descriptor = toolCallDescriptor(executor, toolUse.name, input, context, toolUse.id);

  return settleToolCall(executor, options.redactor, descriptor, async () => {
    if (signal.aborted) {
      return {
        tool: toolUse.name,
        ok: false,
        summary: 'Cancelled by operator before execution.',
        results: [],
      };
    }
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
    if (
      options.planFirst &&
      run.targetHosts.length > 1 &&
      !planApproved &&
      isRemoteMutation(toolUse.name, input)
    ) {
      return {
        tool: toolUse.name,
        ok: false,
        summary:
          'BLOCKED: a plan is required before running or writing on a multi-host target. Call propose_plan first.',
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
        summary: options.redactor.redact(parsed.message),
        results: [],
      };
    }
    const result = await spec.handler(executor, parsed.input, context);
    if (toolUse.name === 'update_todo' && Array.isArray(parsed.input.todos)) {
      task.todos = (parsed.input.todos as TodoItem[]).map((todo) => ({
        ...todo,
        content: options.redactor.redact(todo.content),
      }));
    }
    return result;
  });
}
