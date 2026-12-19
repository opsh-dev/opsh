import type { TaskRecord } from '../core/types.js';
import type { AgentRuntime } from './runtime.js';
import {
  formatRunbookPreview,
  oneLine,
  resolveVariables,
  type RenderedRunbookStep,
} from './runbooks.js';
import { classifyRunbookSteps, checkRunbookTargets } from './runbookPlan.js';
import { newTaskId } from './taskId.js';
import { detectionFailureMessage } from '../core/targetRuntime.js';
import type { RunbookRunOptions } from './types.js';
import { settleToolCall, toolCallDescriptor } from './tools.js';
import { secretRedactionValues, validateSecretVariables } from './runbookSecrets.js';

/**
 * Execute a runbook sequentially without the LLM. Every step goes through
 * `ToolExecutor`, so target containment, risk classification, approvals,
 * sudo prompts, timeouts, redaction, audit, and the run journal are unchanged.
 */
export async function runRunbook(
  runtime: AgentRuntime,
  run: RunbookRunOptions,
): Promise<TaskRecord> {
  const { options } = runtime;
  const runbook = run.runbook;
  const onEvent = run.onEvent;
  const prompt = `/runbook ${runbook.id}`;
  const task: TaskRecord = {
    id: newTaskId(),
    prompt: options.redactor.redact(prompt),
    targetExpression: run.targetExpression,
    targetHosts: [...run.targetHosts],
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
  options.approvals.resetTask(task.id);
  runtime.emit({ type: 'task-start', task });

  const targetSet = new Set(run.targetHosts);
  const abort = new AbortController();
  const onAbort = (): void => abort.abort();
  run.signal?.addEventListener('abort', onAbort, { once: true });
  const signal = abort.signal;

  if (run.targetHosts.length === 0) {
    task.status = 'failed';
    task.summary = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
    return runtime.finish(task, signal, run.signal, onAbort);
  }

  let runRedactor = options.redactor;
  try {
    // A caller may pass only overrides. Resolve defaults and reject missing
    // required values before any host is touched.
    const variables = resolveVariables(runbook, run.variables);
    const secretVariables = validateSecretVariables(runbook, run.secretVariables ?? {});
    if (Object.keys(secretVariables).length > 0) {
      runRedactor = options.redactor.withSecrets(secretRedactionValues(secretVariables));
    }
    const resolvedVariables = { ...variables, ...secretVariables };
    const detection = await options.targets.prepare(
      run.targetHosts,
      { taskId: task.id, prompt: task.prompt },
      signal,
    );
    if (signal.aborted) throw new Error('cancelled');
    if (detection.unresolved.length > 0) {
      task.status = 'failed';
      task.summary = detectionFailureMessage(detection.unresolved);
      runtime.emit({ type: 'error', message: task.summary });
      return runtime.finish(task, signal, run.signal, onAbort);
    }

    const targetCheck = checkRunbookTargets(options.targets, run.targetHosts);
    if (!targetCheck.ok) {
      task.status = 'failed';
      task.summary = `Runbook "${runbook.id}" cannot run: ${targetCheck.reason}`;
      runtime.emit({ type: 'error', message: task.summary });
      return runtime.finish(task, signal, run.signal, onAbort);
    }

    // Resolve and classify every step before running any of them. This lets a
    // plan-mode lock refuse the whole change runbook instead of partially
    // executing its read-only prefix.
    const steps = classifyRunbookSteps({
      runbook: {
        ...runbook,
        steps: runbook.steps.map((step) => ({ ...step, name: oneLine(step.name) })),
      },
      variables: resolvedVariables,
      targets: options.targets,
      targetHosts: run.targetHosts,
      shell: targetCheck.shell,
      classifier: runtime.options.executor.options.classifier,
    });
    const preview = formatRunbookPreview(
      runbook,
      run.targetExpression,
      run.targetHosts,
      steps.map((step) => ({ ...step, command: runRedactor.redact(step.command) })),
    );

    if (options.approvals.getMode() === 'plan') {
      const blocked = steps.find((step) => step.risk !== 'read-only');
      if (blocked) {
        task.status = 'failed';
        task.summary = `Plan mode blocks runbook "${runbook.id}": step "${blocked.name}" is ${blocked.risk}. Switch to build mode to execute it.`;
        runtime.emit({ type: 'error', message: task.summary });
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }

    if (run.confirmRunbook) {
      const approval = await options.approvals.approveRunbook(preview, run.targetHosts, signal);
      if (!approval.approved) {
        task.status = 'cancelled';
        task.summary = `Runbook "${runbook.id}" was not approved.`;
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }

    let failedStep: RenderedRunbookStep | undefined;
    const outcomes: string[] = [];
    let previousOutcomes = new Map<string, 'success' | 'failure' | 'skipped'>();
    let executed = 0;
    for (const [index, step] of steps.entries()) {
      if (signal.aborted) throw new Error('cancelled');
      const activeHosts = step.hosts.filter((host) => {
        if (step.when === 'always') return true;
        const previous = previousOutcomes.get(host);
        return step.when === 'success' ? previous === 'success' : previous === 'failure';
      });
      if (activeHosts.length === 0) {
        previousOutcomes = new Map(step.hosts.map((host) => [host, 'skipped'] as const));
        outcomes.push(`${step.name}: skipped (when ${step.when})`);
        continue;
      }
      task.iterations++;
      executed++;
      const input: Record<string, unknown> = {
        hosts: activeHosts,
        command: step.command,
        ...(step.sudo ? { sudo: true } : {}),
        ...(runbook.steps[index]?.timeout ? { timeout: runbook.steps[index]!.timeout } : {}),
      };
      const context = {
        taskId: task.id,
        prompt: `${prompt}: ${step.name}`,
        targetExpression: run.targetExpression,
        targetHosts: run.targetHosts,
        targetSet,
        signal,
      };
      const result = await settleToolCall(
        options.executor,
        runRedactor,
        toolCallDescriptor(options.executor, 'run_command', input, context),
        () => options.executor.runCommand(input, context),
        { rethrow: true },
      );
      task.toolCalls.push({
        id: `runbook-${index + 1}-${Date.now()}`,
        name: 'run_command',
        input: runRedactor.redactObject(input),
        result,
      });
      const resultByHost = new Map((result.results ?? []).map((entry) => [entry.host, entry]));
      const stepOutcomes = new Map<string, 'success' | 'failure'>();
      for (const host of activeHosts) {
        stepOutcomes.set(host, resultByHost.get(host)?.status === 'ok' ? 'success' : 'failure');
      }
      previousOutcomes = new Map(
        step.hosts.map((host) => [host, stepOutcomes.get(host) ?? 'skipped'] as const),
      );
      outcomes.push(`${step.name}: ${result.summary}`);
      const failed = !result.ok || activeHosts.some((host) => stepOutcomes.get(host) !== 'success');
      if (failed) {
        failedStep ??= step;
        if (step.on_failure !== 'continue') break;
      }
    }

    if (failedStep) {
      task.status = 'failed';
      task.summary = runRedactor.redact(
        `Runbook "${runbook.id}" failed at step "${failedStep.name}". ${outcomes.join(' | ')}`,
      );
    } else {
      task.status = 'completed';
      const skipped = steps.length - executed;
      const progress =
        skipped > 0
          ? `completed ${executed} of ${steps.length} steps`
          : `completed ${steps.length} step${steps.length === 1 ? '' : 's'}`;
      task.summary = runRedactor.redact(
        `Runbook "${runbook.id}" ${progress} on ${run.targetHosts.length} host${
          run.targetHosts.length === 1 ? '' : 's'
        }. ${outcomes.join(' | ')}`,
      );
    }
    task.endedAt = new Date().toISOString();
  } catch (error) {
    task.status = signal.aborted ? 'cancelled' : 'failed';
    task.summary = signal.aborted
      ? 'Runbook cancelled by the operator.'
      : runRedactor.redact(error instanceof Error ? error.message : String(error));
    runtime.emit({ type: 'error', message: task.summary });
  }

  return runtime.finish(task, signal, run.signal, onAbort);
}
