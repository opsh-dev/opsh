import type { TaskRecord } from '../core/types.js';
import { mixedFamilyError, profileForHostName, profileLabel, type TargetProfile } from '../core/profile.js';
import type { AgentRuntime } from './runtime.js';
import {
  formatRunbookPreview,
  oneLine,
  renderCommand,
  resolveStepHosts,
  resolveVariables,
  type RenderedRunbookStep,
} from './runbooks.js';
import { newTaskId } from './taskId.js';
import { detectionFailureMessage } from './targetDetection.js';
import type { RunbookRunOptions } from './types.js';

function runbookShell(profile: TargetProfile): 'sh' | 'powershell' | 'vendor' {
  return profile.family === 'windows' ? 'powershell' : profile.family === 'vendor' ? 'vendor' : 'sh';
}

function riskForStep(
  runtime: AgentRuntime,
  command: string,
  sudo: boolean,
  hosts: string[],
): RenderedRunbookStep['risk'] {
  const profiles = hosts.map((host) => profileForHostName(host, runtime.options.hosts));
  const assessments = profiles.map((profile) =>
    runtime.options.executor.options.classifier.classify(command, profile),
  );
  const rank = { 'read-only': 0, modifying: 1, destructive: 2 } as const;
  const base = assessments.reduce((best, next) =>
    rank[next.level] > rank[best.level] ? next : best,
  );
  return sudo && base.level === 'read-only' ? 'modifying' : base.level;
}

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

  try {
    // A caller may pass only overrides. Resolve defaults and reject missing
    // required values before any host is touched.
    const variables = resolveVariables(runbook, run.variables);
    if (options.prepareHosts) await options.prepareHosts(run.targetHosts, signal);
    if (signal.aborted) throw new Error('cancelled');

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

    const targetProfiles = run.targetHosts.map((host) => profileForHostName(host, options.hosts));
    const unresolvedHosts = run.targetHosts.filter((_host, index) => !targetProfiles[index]!.resolved);
    if (unresolvedHosts.length > 0) {
      task.status = 'failed';
      task.summary = `Runbook "${runbook.id}" is waiting for platform detection on ${unresolvedHosts.join(', ')}. Set platform/shell or retry auto-detection.`;
      runtime.emit({ type: 'error', message: task.summary });
      return runtime.finish(task, signal, run.signal, onAbort);
    }
    const unsupported = targetProfiles.find((profile) => !profile.supportsExec);
    if (unsupported) {
      task.status = 'failed';
      task.summary = `Runbook "${runbook.id}" cannot run on ${profileLabel(unsupported)}: that profile has no command execution.`;
      runtime.emit({ type: 'error', message: task.summary });
      return runtime.finish(task, signal, run.signal, onAbort);
    }
    const familyError = mixedFamilyError(targetProfiles);
    if (familyError) {
      task.status = 'failed';
      task.summary = `Runbook "${runbook.id}" cannot run across mixed platforms. ${familyError}`;
      runtime.emit({ type: 'error', message: task.summary });
      return runtime.finish(task, signal, run.signal, onAbort);
    }
    const shell = runbookShell(targetProfiles[0]!);

    // Resolve and classify every step before running any of them. This lets a
    // plan-mode lock refuse the whole change runbook instead of partially
    // executing its read-only prefix.
    const steps: RenderedRunbookStep[] = runbook.steps.map((step) => {
      const command = renderCommand(step.command, variables, shell);
      const hosts = resolveStepHosts(step, options.hosts, run.targetHosts);
      return {
        name: oneLine(step.name),
        command,
        hosts,
        risk: riskForStep(runtime, command, step.sudo === true, hosts),
        sudo: step.sudo === true,
      };
    });
    const preview = formatRunbookPreview(
      runbook,
      run.targetExpression,
      run.targetHosts,
      steps,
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

    if (
      !run.confirmRunbook &&
      options.confirmMultiHost &&
      run.targetHosts.length > options.confirmThreshold
    ) {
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
    for (const [index, step] of steps.entries()) {
      if (signal.aborted) throw new Error('cancelled');
      task.iterations++;
      const result = await options.executor.runCommand(
        {
          hosts: step.hosts,
          command: step.command,
          ...(step.sudo ? { sudo: true } : {}),
          ...(runbook.steps[index]?.timeout ? { timeout: runbook.steps[index]!.timeout } : {}),
        },
        {
          taskId: task.id,
          prompt: `${prompt}: ${step.name}`,
          targetExpression: run.targetExpression,
          targetHosts: run.targetHosts,
          targetSet,
          signal,
        },
      );
      task.toolCalls.push({
        id: `runbook-${index + 1}-${Date.now()}`,
        name: 'run_command',
        input: options.redactor.redactObject({
          hosts: step.hosts,
          command: step.command,
          ...(step.sudo ? { sudo: true } : {}),
          ...(runbook.steps[index]?.timeout
            ? { timeout: runbook.steps[index]!.timeout }
            : {}),
        }),
        result,
      });
      outcomes.push(`${step.name}: ${result.summary}`);
      if (!result.ok) {
        failedStep ??= step;
        if (!runbook.steps[index]?.continueOnError) break;
      }
    }

    if (failedStep) {
      task.status = 'failed';
      task.summary = options.redactor.redact(
        `Runbook "${runbook.id}" failed at step "${failedStep.name}". ${outcomes.join(' | ')}`,
      );
    } else {
      task.status = 'completed';
      task.summary = options.redactor.redact(
        `Runbook "${runbook.id}" completed ${steps.length} step${
          steps.length === 1 ? '' : 's'
        } on ${run.targetHosts.length} host${run.targetHosts.length === 1 ? '' : 's'}. ${outcomes.join(
          ' | ',
        )}`,
      );
    }
    task.endedAt = new Date().toISOString();
  } catch (error) {
    task.status = signal.aborted ? 'cancelled' : 'failed';
    task.summary = signal.aborted
      ? 'Runbook cancelled by the operator.'
      : options.redactor.redact(error instanceof Error ? error.message : String(error));
    runtime.emit({ type: 'error', message: task.summary });
  }

  return runtime.finish(task, signal, run.signal, onAbort);
}
