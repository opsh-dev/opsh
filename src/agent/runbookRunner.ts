import { setTimeout as sleep } from 'node:timers/promises';
import type { RolloutRecord, TaskRecord } from '../core/types.js';
import type { AgentRuntime } from './runtime.js';
import {
  formatRunbookPreview,
  oneLine,
  resolveVariables,
  type RenderedRunbookStep,
} from './runbooks.js';
import { classifyRunbookSteps, checkRunbookTargets } from './runbookPlan.js';
import { formatRolloutSummary, planBatches, runbookDigest } from './rollout.js';
import { newTaskId } from './taskId.js';
import { detectionFailureMessage } from '../core/targetRuntime.js';
import type { RunbookRunOptions } from './types.js';
import { settleToolCall, toolCallDescriptor } from './tools.js';
import { secretRedactionValues, validateSecretVariables } from './runbookSecrets.js';

/**
 * Execute a runbook sequentially without the LLM. Every step goes through
 * `ToolExecutor`, so target containment, risk classification, approvals,
 * sudo prompts, timeouts, redaction, audit, and the run journal are unchanged.
 * With a rollout, all steps run on one batch of hosts before the next batch.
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

  const rollout = runbook.rollout;
  const completedHosts = new Set(rollout ? run.completedHosts : []);
  const hosts = run.targetHosts.filter((host) => !completedHosts.has(host));
  const targetSet = new Set(hosts);
  const abort = new AbortController();
  const onAbort = (): void => abort.abort();
  run.signal?.addEventListener('abort', onAbort, { once: true });
  const signal = abort.signal;

  if (run.targetHosts.length === 0) {
    task.status = 'failed';
    task.summary = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
    return runtime.finish(task, signal, run.signal, onAbort);
  }

  if (hosts.length === 0) {
    task.status = 'failed';
    task.summary = `Runbook "${runbook.id}" has no hosts left to run on.`;
    return runtime.finish(task, signal, run.signal, onAbort);
  }

  let runRedactor = options.redactor;
  let record: RolloutRecord | undefined;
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
      hosts,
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

    const targetCheck = checkRunbookTargets(options.targets, hosts);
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
      completedHosts,
      shell: targetCheck.shell,
      classifier: runtime.options.executor.options.classifier,
    });
    const batches = rollout ? planBatches(hosts, rollout.batches, run.targetHosts.length) : [hosts];
    const preview = formatRunbookPreview(
      runbook,
      run.targetExpression,
      hosts,
      steps.map((step) => ({ ...step, command: runRedactor.redact(step.command) })),
      rollout ? { rollout, batches, completedHosts: [...completedHosts] } : undefined,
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
      const approval = await options.approvals.approveRunbook(
        preview,
        hosts,
        signal,
        rollout
          ? {
              taskId: task.id,
              commands: steps.map((step) =>
                options.executor.planCommand(step.command, step.hosts, step.sudo),
              ),
            }
          : undefined,
      );
      if (!approval.approved) {
        task.status = 'cancelled';
        task.summary = `Runbook "${runbook.id}" was not approved.`;
        return runtime.finish(task, signal, run.signal, onAbort);
      }
    }

    let failedStep: RenderedRunbookStep | undefined;
    let deniedStep: RenderedRunbookStep | undefined;
    let declined = false;
    const outcomes: string[] = [];
    let executed = 0;
    if (rollout) {
      record = {
        runbookId: runbook.id,
        digest: runbookDigest(runbook),
        variables: runRedactor.redactObject(variables),
        settings: rollout,
        done: [...completedHosts],
        failed: [],
        allowed: [],
        partial: [],
        notStarted: [...hosts],
      };
      task.rollout = record;
    }
    const maxFailures = rollout?.max_failures ?? 0;
    let unsaved = false;
    /** Save which hosts are done and which are being changed, in case this process dies. */
    const checkpoint = async (): Promise<void> => {
      try {
        await runtime.checkpoint(task);
      } catch (error) {
        if (unsaved) return;
        unsaved = true;
        runtime.emit({
          type: 'notice',
          message: `The progress of this run could not be saved, so it cannot be resumed if opsh stops unexpectedly: ${(error as Error).message}`,
        });
      }
    };
    /** Hosts out of the run: a step that must succeed failed there. */
    const dropped = new Set<string>();

    rolling: for (const [batchIndex, batch] of batches.entries()) {
      if (record) {
        if (batchIndex > 0) {
          if (rollout?.pause) {
            runtime.emit({ type: 'notice', message: `Waiting ${rollout.pause}s before the next batch.` });
            await sleep(rollout.pause * 1000, undefined, { signal });
          }
          if (batchIndex === 1 && run.confirmRunbook) {
            const decision = await options.approvals.approveRolloutContinue(
              continueReport(record, batches),
              record.notStarted,
              signal,
            );
            if (!decision.approved) {
              if (signal.aborted) throw new Error('cancelled');
              declined = true;
              break;
            }
          }
          // A long rollout can outlive the connections made at its start.
          await options.targets.ensureConnected(batch, signal);
        }
        if (signal.aborted) throw new Error('cancelled');
        runtime.emit({
          type: 'notice',
          message: `Batch ${batchIndex + 1} of ${batches.length}: ${batch.join(', ')}`,
        });
        record.notStarted = record.notStarted.filter((host) => !batch.includes(host));
        record.partial = [...batch];
        await checkpoint();
        if (batchIndex === 0 && !unsaved) {
          runtime.emit({
            type: 'notice',
            message: `If opsh stops unexpectedly, continue with: opsh runbook run ${runbook.id} --resume ${task.id}`,
          });
        }
      }

      const inBatch = new Set(batch);
      let previousOutcomes = new Map<string, 'success' | 'failure' | 'skipped'>();
      for (const [index, step] of steps.entries()) {
        if (signal.aborted) throw new Error('cancelled');
        if (batch.every((host) => dropped.has(host))) break;
        const scope = step.hosts.filter((host) => inBatch.has(host) && !dropped.has(host));
        const activeHosts = scope.filter((host) => {
          if (step.when === 'always') return true;
          const previous = previousOutcomes.get(host);
          return step.when === 'success' ? previous === 'success' : previous === 'failure';
        });
        if (activeHosts.length === 0) {
          previousOutcomes = new Map(scope.map((host) => [host, 'skipped'] as const));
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
          targetHosts: hosts,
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
          id: `runbook-${batchIndex + 1}-${index + 1}-${Date.now()}`,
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
          scope.map((host) => [host, stepOutcomes.get(host) ?? 'skipped'] as const),
        );
        outcomes.push(`${step.name}: ${result.summary}`);
        const failedHosts = activeHosts.filter((host) => stepOutcomes.get(host) !== 'success');
        // A step cut short by a cancel is not a failure.
        if (signal.aborted && failedHosts.length > 0) throw new Error('cancelled');
        if (result.ok && failedHosts.length === 0) continue;
        failedStep ??= step;
        if (!record) {
          if (step.on_failure !== 'continue') break;
          continue;
        }
        // A refusal is about the command, not the hosts: no other batch may run it either.
        if (result.denied || result.blocked) {
          deniedStep = step;
          break rolling;
        }
        const failures = failedHosts.map((host) => ({ host, step: step.name }));
        if (step.on_failure === 'continue') {
          record.allowed.push(...failures);
          continue;
        }
        record.failed.push(...failures);
        for (const host of failedHosts) dropped.add(host);
        record.partial = record.partial.filter((host) => !dropped.has(host));
        if (dropped.size > maxFailures) break rolling;
      }
      if (record) {
        record.done.push(...record.partial);
        record.partial = [];
        await checkpoint();
      }
    }

    if (record) {
      const failedCount = `${dropped.size} ${dropped.size === 1 ? 'host' : 'hosts'} failed`;
      const finished = record.partial.length === 0 && record.notStarted.length === 0;
      task.status = declined ? 'cancelled' : failedStep ? 'failed' : 'completed';
      const outcome = declined
        ? 'was not continued after the first batch'
        : deniedStep
          ? `stopped: step "${deniedStep.name}" was not allowed to run`
          : dropped.size > 0
            ? `${finished ? 'finished, but' : 'stopped:'} ${failedCount} (limit ${maxFailures})`
            : failedStep
              ? 'finished, but some steps failed'
              : 'completed';
      task.summary = runRedactor.redact(formatRolloutSummary(task.id, record, outcome));
    } else if (failedStep) {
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
    const message = runRedactor.redact(error instanceof Error ? error.message : String(error));
    task.summary = record
      ? runRedactor.redact(
          formatRolloutSummary(
            task.id,
            record,
            signal.aborted ? 'was cancelled by the operator' : `stopped: ${message.replace(/\.$/, '')}`,
          ),
        )
      : signal.aborted
        ? 'Runbook cancelled by the operator.'
        : message;
    runtime.emit({ type: 'error', message: task.summary });
  }

  return runtime.finish(task, signal, run.signal, onAbort);
}

/** What the operator sees after the first batch, before the other hosts are touched. */
function continueReport(record: RolloutRecord, batches: readonly string[][]): string {
  const [first = [], ...rest] = batches;
  const failed = new Map(record.failed.map(({ host, step }) => [host, step]));
  const allowed = new Map(record.allowed.map(({ host, step }) => [host, step]));
  return [
    'Batch 1 finished:',
    ...first.map((host) =>
      failed.has(host)
        ? `  ${host}: failed at "${failed.get(host)}"`
        : `  ${host}: done${allowed.has(host) ? `, "${allowed.get(host)}" failed and was allowed` : ''}`,
    ),
    '',
    'Still to do:',
    ...rest.map((batch, index) => `  Batch ${index + 2}: ${batch.join(', ')}`),
    '',
    'The remaining batches then start on their own. Steps that always ask still ask.',
  ].join('\n');
}
