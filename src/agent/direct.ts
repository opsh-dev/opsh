import { newTaskId } from './taskId.js';
import { detectionFailureMessage } from './targetDetection.js';
import type { TaskRecord } from '../core/types.js';
import type { AgentRuntime } from './runtime.js';
import type { DirectCommandOptions } from './types.js';

/**
 * Run one operator-supplied command without invoking the LLM.
 * The same target, risk, approval, timeout, audit, and redaction gates apply.
 */
export async function runDirectCommand(
  runtime: AgentRuntime,
  run: DirectCommandOptions,
): Promise<TaskRecord> {
  const { options } = runtime;
  const onEvent = run.onEvent;
  const command = run.command.trim();
  const prompt = run.prompt ?? `$ ${command}`;
  const task: TaskRecord = {
    id: newTaskId(),
    prompt: options.redactor.redact(prompt),
    targetExpression: run.targetExpression,
    targetHosts: run.targetHosts,
    startedAt: new Date().toISOString(),
    mode: options.approvals.getMode(),
    commandResults: [],
    toolCalls: [],
    iterations: 1,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'running',
  };
  runtime.currentTask = task;
  runtime.currentOnEvent = onEvent;
  options.approvals.resetTask(task.id);
  runtime.emit({ type: 'task-start', task });

  const targetSet = new Set(run.targetHosts);
  const abort = new AbortController();
  const onAbort = (): void => abort.abort();
  run.signal?.addEventListener('abort', onAbort, { once: true });
  const signal = abort.signal;

  if (!command) {
    task.status = 'failed';
    task.summary = 'No command was supplied. Use /run to enter one.';
    return runtime.finish(task, signal, run.signal, onAbort);
  }
  if (run.targetHosts.length === 0) {
    task.status = 'failed';
    task.summary = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
    return runtime.finish(task, signal, run.signal, onAbort);
  }

  try {
    if (options.prepareHosts) await options.prepareHosts(run.targetHosts, signal);
    if (options.getStatus) {
      const connectedCount = run.targetHosts.filter((name) => options.getStatus!(name) === 'connected').length;
      if (connectedCount === 0) {
        task.status = 'cancelled';
        task.summary =
          'All hosts in the target set are disconnected. Nothing was executed. Connect hosts from /hosts, then retry.';
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }
    if (options.detectTargets) {
      const detection = await options.detectTargets(
        run.targetHosts,
        { taskId: task.id, prompt: task.prompt },
        signal,
      );
      if (detection.unresolved.length > 0) {
        task.status = 'failed';
        task.summary = detectionFailureMessage(detection.unresolved);
        runtime.emit({ type: 'error', message: task.summary });
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }
    if (options.confirmMultiHost && run.targetHosts.length > options.confirmThreshold) {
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

    const result = await options.executor.runCommand(
      {
        hosts: run.targetHosts,
        command,
        ...(run.sudo ? { sudo: true } : {}),
        ...(run.timeout ? { timeout: run.timeout } : {}),
      },
      {
        taskId: task.id,
        prompt,
        targetExpression: run.targetExpression,
        targetHosts: run.targetHosts,
        targetSet,
        signal,
      },
    );
    task.toolCalls.push({
      id: `direct-${Date.now()}`,
      name: 'run_command',
      input: options.redactor.redactObject({
        hosts: run.targetHosts,
        command,
        ...(run.sudo ? { sudo: true } : {}),
        ...(run.timeout ? { timeout: run.timeout } : {}),
      }),
      result,
    });
    task.summary = options.redactor.redact(result.summary);
    task.status = task.commandResults.length > 0 ? 'completed' : 'cancelled';
    task.endedAt = new Date().toISOString();
  } catch (error) {
    task.status = signal.aborted ? 'cancelled' : 'failed';
    task.summary = signal.aborted
      ? 'Task cancelled by the operator.'
      : options.redactor.redact(error instanceof Error ? error.message : String(error));
    runtime.emit({ type: 'error', message: task.summary });
  }

  return runtime.finish(task, signal, run.signal, onAbort);
}
