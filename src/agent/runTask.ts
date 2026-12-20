import type { LLMContentBlock, LLMMessage, LLMToolUseBlock } from '../llm/types.js';
import { LLMError, describeFailure } from '../llm/errors.js';
import { policyFromConfig, type RetryInfo } from '../llm/retry.js';
import { ToolCatalog } from '../tools/registry.js';
import { createMcpToolSpecs } from '../tools/mcp/tools.js';
import type { McpToolDescriptor } from '../tools/mcp/manager.js';
import { newTaskId } from './taskId.js';
import { detectionFailureMessage } from '../core/targetRuntime.js';
import { UserError } from '../util/errors.js';
import type { TaskRecord } from '../core/types.js';
import { ActivityRecorder } from './activity.js';
import { TaskContext } from './taskContext.js';
import { runModelTurn } from './modelTurn.js';
import { runToolTurn } from './toolTurn.js';
import { recordUsage } from './taskUsage.js';
import { buildSystemPrompt } from './systemPrompt.js';
import { loadContextSources } from './contextSources.js';
import type { AgentRuntime } from './runtime.js';
import type { RunTaskOptions } from './types.js';

/** Continue a response cut off by the output limit. */
const MAX_OUTPUT_CONTINUATIONS = 2;
const CONTINUE_AFTER_OUTPUT_LIMIT =
  'Your last response hit the output token limit. Do not apologize, recap, or repeat yourself. Continue exactly where you stopped, in smaller pieces if needed.';

/** Sent with no tools on the configured final step so the task ends with a report. */
const FINAL_STEP_PROMPT =
  'This is the last model step for this task: tools will not run. Reply with what you did, what remains, and the next steps.';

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

/**
 * The task loop. It owns setup, target preparation, iteration limits, the
 * final-step wrap-up, and status; the live history lives in `TaskContext`, one
 * model call in `modelTurn`, one tool round in `toolTurn`, and cost accounting
 * in `taskUsage`.
 */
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
  // The model-facing exchange for this turn, persisted with the session. It is
  // independent of TaskContext's compacted copy so the turn stays self-contained.
  const turnMessages: LLMMessage[] = [
    { role: 'user', content: [{ type: 'text', text: task.prompt }] },
  ];
  const activity = new ActivityRecorder();
  task.activity = activity.steps;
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
    return runtime.finish(task, signal, run.signal, onAbort, turnMessages);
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
        return runtime.finish(task, signal, run.signal, onAbort, turnMessages);
      }
      if (detection.unresolved.length > 0) {
        task.status = 'failed';
        task.summary = detectionFailureMessage(detection.unresolved);
        runtime.emit({ type: 'error', message: task.summary });
        return runtime.finish(task, signal, run.signal, onAbort, turnMessages);
      }
    }

    const contextSources = await loadContextSources({
      ...(run.workspace ? { workspaceRoot: run.workspace.root } : {}),
      ...(options.userConfigDir ? { userConfigDir: options.userConfigDir } : {}),
      redactor: options.redactor,
    });
    for (const warning of contextSources.warnings) {
      runtime.emit({ type: 'notice', message: options.redactor.redact(warning) });
    }

    let mcpTools: McpToolDescriptor[] = [];
    if (options.mcp) {
      const statuses = await options.mcp.connectAll({ signal });
      for (const status of statuses) {
        if (status.error) {
          runtime.emit({
            type: 'notice',
            message: options.redactor.redact(
              `MCP server "${status.name}" unavailable: ${status.error}`,
            ),
          });
        }
      }
      mcpTools = options.mcp.tools();
    }
    const toolCatalog = new ToolCatalog(createMcpToolSpecs(mcpTools));

    const system = buildSystemPrompt({
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      targets: options.targets,
      readOnly: runtime.readOnly,
      ...(run.workspace ? { workspaceRoot: run.workspace.root } : {}),
      contextSources,
      mcpTools,
    });

    const userContent: LLMContentBlock[] = [
      {
        type: 'text',
        text: options.redactor.redact(run.prompt),
      },
    ];
    const retryPolicy = policyFromConfig(options.llmRetry);
    const taskRun: RunTaskOptions = { ...run, contextSources, toolCatalog };
    const tools = toolCatalog.definitionsForMode(
      runtime.readOnly,
      Boolean(run.workspace),
      hasTargets,
      contextSources.skills.length > 0,
    );
    const toolsChars = JSON.stringify(tools).length;
    const context = new TaskContext({
      system,
      toolsChars,
      messages: [...runtime.contextMessages(), { role: 'user', content: userContent }],
      provider,
      signal,
      policy: retryPolicy,
      redactor: options.redactor,
      emit: (event) => runtime.emit(event),
      onUsage: (usage, primary, emit) => recordUsage(runtime, task, usage, primary, emit),
      isRunning: () => task.status === 'running',
      ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
      maxTokens: options.maxTokens,
      ...(options.maxContextChars !== undefined ? { maxContextChars: options.maxContextChars } : {}),
      ...(options.compactionKeepTokens !== undefined
        ? { compactionKeepTokens: options.compactionKeepTokens }
        : {}),
    });

    // Keep the live task history and the persisted turn history in step. The
    // persisted copy is bounded only when the turn is recorded.
    const appendMessage = (message: LLMMessage): void => {
      context.append(message);
      turnMessages.push(message);
    };

    let finalSummary: string | undefined;
    let lastText = '';
    let outputContinuations = 0;
    let continuedText = '';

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
        appendMessage({
          role: 'user',
          content: [{ type: 'text', text: FINAL_STEP_PROMPT }],
        });
        runtime.emit({
          type: 'notice',
          message: `Tool-call limit reached (${options.maxToolIterations}); asking the model to wrap up.`,
        });
      }
      await context.prepareForCall(lastStep);

      const turn = await runModelTurn({
        provider,
        system,
        tools: lastStep ? [] : tools,
        maxTokens: options.maxTokens,
        temperature: options.temperature,
        ...(runtime.reasoningEffort ? { reasoningEffort: runtime.reasoningEffort } : {}),
        signal,
        policy: retryPolicy,
        redactor: options.redactor,
        context,
        activity,
        emit: (event) => runtime.emit(event),
        onRetry: (info: RetryInfo): void => {
          const message = options.redactor.redact(info.message);
          const retry = {
            attempt: info.attempt,
            delayMs: info.delayMs,
            at: new Date(info.retryAt).toISOString(),
            kind: info.error.kind,
            message,
          };
          task.retries = [...(task.retries ?? []), retry];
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

      recordUsage(runtime, task, turn.usage);
      if (options.maxCostUsd > 0 && task.usage.costUsd > options.maxCostUsd) {
        throw new UserError(
          `opsh: task cost cap reached ($${task.usage.costUsd.toFixed(4)} > $${options.maxCostUsd}).`,
        );
      }

      const assistantText = turn.text;
      if (assistantText) lastText = assistantText;
      else lastText += turn.streamedText;
      const safeAssistantContent: LLMContentBlock[] = turn.content.map((block) => {
        if (block.type === 'text') return { type: 'text', text: options.redactor.redact(block.text) };
        if (block.type === 'tool_use') {
          return { ...block, input: options.redactor.redactObject(block.input) };
        }
        // Thinking blocks carry provider signatures. Do not alter them; they
        // are not persisted in task history, only passed back to the model.
        return block;
      });
      appendMessage({ role: 'assistant', content: safeAssistantContent });
      const toolUses = turn.content.filter(
        (block): block is LLMToolUseBlock => block.type === 'tool_use',
      );
      activity.finishTurn(toolUses.length > 0);

      if (lastStep) {
        finalSummary = assistantText || lastText || 'Stopped at the configured tool-call limit.';
        break;
      }
      if (toolUses.length === 0) {
        if (outputLimited(turn.stopReason)) {
          continuedText = joinContinuation(continuedText, assistantText);
          if (outputContinuations < MAX_OUTPUT_CONTINUATIONS) {
            outputContinuations++;
            appendMessage({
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

      const toolTurn = await runToolTurn({
        runtime,
        task,
        toolUses,
        targetSet,
        run: taskRun,
        signal,
        activity,
      });
      if (toolTurn.finalSummary !== undefined) finalSummary = toolTurn.finalSummary;
      // Always keep the tool_use/tool_result pairing, even for the summarize
      // and rejected-plan paths that end the task here.
      if (toolTurn.toolResults.length > 0) {
        appendMessage({ role: 'user', content: toolTurn.toolResults });
      }
      if (toolTurn.stop) break;
    }

    if (task.status === 'running') {
      task.status = signal.aborted ? 'cancelled' : 'completed';
      task.summary = signal.aborted
        ? 'Task cancelled by the operator.'
        : finalSummary ?? lastText ?? 'Task complete.';
      task.endedAt = new Date().toISOString();
    }
  } catch (error) {
    // Keep any partial reasoning/answer streamed before the abort or failure.
    activity.finishInterrupted();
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

  return runtime.finish(task, signal, run.signal, onAbort, turnMessages);
}
