import fs from 'node:fs/promises';
import process from 'node:process';
import { AgentEngine } from '../../agent/engine.js';
import { HeadlessApprover } from '../../agent/headless.js';
import {
  formatRunbookPreview,
  loadRunbook,
  loadRunbooks,
  parseVariableAssignment,
  renderCommand,
  resolveInvocationTarget,
  resolveStepHosts,
  resolveVariables,
  type RenderedRunbookStep,
  type RunbookDocument,
} from '../../agent/runbooks.js';
import { createServices } from '../../agent/services.js';
import { APPROVAL_MODES, isApprovalMode } from '../../safety/modes.js';
import { projectRunbooksDir, runbooksDir, tasksDir } from '../../util/paths.js';
import { fail } from '../../startup.js';
import { headlessEventPrinter } from '../eventPrinter.js';

interface ParsedRunbookArgs {
  flags: Map<string, string | true>;
  sets: string[];
  positional: string[];
}

function parseRunbookArgs(args: string[]): ParsedRunbookArgs {
  const flags = new Map<string, string | true>();
  const sets: string[] = [];
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--set') {
      const value = args[++index];
      if (!value) fail('opsh: --set requires name=value');
      sets.push(value);
      continue;
    }
    if (arg.startsWith('--set=')) {
      sets.push(arg.slice('--set='.length));
      continue;
    }
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags.set(key, next);
        index++;
      } else {
        flags.set(key, true);
      }
      continue;
    }
    positional.push(arg);
  }
  return { flags, sets, positional };
}

function classifySteps(
  runbook: RunbookDocument,
  variables: Record<string, string>,
  hostConfigs: Parameters<typeof resolveStepHosts>[1],
  targetHosts: readonly string[],
  classifier: { classify(command: string): { level: RenderedRunbookStep['risk'] } },
): RenderedRunbookStep[] {
  return runbook.steps.map((step) => {
    const command = renderCommand(step.command, variables);
    const base = classifier.classify(command);
    return {
      name: step.name,
      command,
      hosts: resolveStepHosts(step, hostConfigs, targetHosts),
      risk: step.sudo === true && base.level === 'read-only' ? 'modifying' : base.level,
      sudo: step.sudo === true,
    };
  });
}

export async function cmdRunbook(args: string[]): Promise<void> {
  const sub = args[0] ?? 'list';
  if (sub === 'list') {
    const { runbooks, warnings } = await loadRunbooks();
    for (const warning of warnings) process.stderr.write(`${warning}\n`);
    if (runbooks.length === 0) {
      process.stdout.write(
        `opsh: no runbooks found (${runbooksDir()} or ${projectRunbooksDir()}).\n`,
      );
      return;
    }
    const idWidth = Math.max(...runbooks.map((runbook) => runbook.id.length));
    for (const runbook of runbooks) {
      const steps = `${runbook.steps.length} step${runbook.steps.length === 1 ? '' : 's'}`;
      process.stdout.write(
        `${runbook.id.padEnd(idWidth)}  ${steps.padEnd(8)}  ${runbook.name}\n`,
      );
    }
    process.stdout.write(
      `opsh: ${runbooks.length} runbook${runbooks.length === 1 ? '' : 's'}\n`,
    );
    return;
  }

  if (sub === 'show') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh runbook show <id>');
    const runbook = await loadRunbook(id);
    process.stdout.write(await fs.readFile(runbook.path, 'utf8'));
    return;
  }

  if (sub !== 'run') {
    fail('opsh: usage: opsh runbook [list|show <id>|run <id> [options]]');
  }

  const id = args[1];
  if (!id) fail('opsh: usage: opsh runbook run <id> --target <expr> [--set name=value]');
  const runbook = await loadRunbook(id);
  const { flags, sets, positional } = parseRunbookArgs(args.slice(2));
  if (positional.length > 0) {
    fail(`opsh: unexpected argument "${positional[0]}". Use --set name=value for variables.`);
  }
  const targetFlag = flags.get('target');
  if (typeof targetFlag !== 'string') {
    fail('opsh: runbook run requires --target <expr>; runbooks use the target you choose for the run.');
  }

  const modeFlag = flags.get('mode');
  if (modeFlag !== undefined && (typeof modeFlag !== 'string' || !isApprovalMode(modeFlag))) {
    fail('opsh: --mode must be plan or build.');
  }
  const assignments: Record<string, string> = {};
  for (const set of sets) {
    const { name, value } = parseVariableAssignment(set);
    if (Object.hasOwn(assignments, name)) {
      fail(`opsh: runbook variable "${name}" was set more than once.`);
    }
    assignments[name] = value;
  }
  const variables = resolveVariables(runbook, assignments);

  const services = await createServices({
    approver: new HeadlessApprover({
      allowModifying: flags.has('allow-modifying'),
      allowDestructive: flags.has('allow-destructive'),
      allowPlan: flags.has('allow-plan'),
    }),
    prompts: {
      password: async (host: string): Promise<string> => {
        throw new Error(`opsh: ${host} needs an SSH password; run opsh interactively instead.`);
      },
      passphrase: async (host: string, keyPath: string): Promise<string> => {
        throw new Error(`opsh: ${keyPath} needs a passphrase for ${host}; run opsh interactively instead.`);
      },
    },
    promptSecret: async (title: string, _label: string, host: string): Promise<string> => {
      throw new Error(`opsh: ${title} for ${host} needs an interactive terminal.`);
    },
    notice: (text, tone) => {
      if (tone === 'warn' || tone === 'error') process.stderr.write(`${text}\n`);
    },
  });

  try {
    const configuredMode = services.config.approval.profile;
    const mode =
      typeof modeFlag === 'string' && isApprovalMode(modeFlag) ? modeFlag : configuredMode;
    if (configuredMode === 'plan' && mode !== 'plan') {
      fail('opsh: approval.profile is plan; build mode is locked by configuration.');
    }
    const resolvedTarget = resolveInvocationTarget(services.hostConfigs, {
      expression: targetFlag,
    });
    if (resolvedTarget.hosts.length === 0) {
      fail(`opsh: runbook "${runbook.id}" target resolved to zero hosts.`);
    }
    const steps = classifySteps(
      runbook,
      variables,
      services.hostConfigs,
      resolvedTarget.hosts.map((host) => host.name),
      services.executor.options.classifier,
    );
    const preview = formatRunbookPreview(
      runbook,
      resolvedTarget.expression,
      resolvedTarget.hosts.map((host) => host.name),
      steps,
    );

    if (flags.has('dry-run')) {
      const safeSteps = steps.map((step) => ({
        ...step,
        command: services.redactor.redact(step.command),
      }));
      if (flags.has('json')) {
        process.stdout.write(
          `${JSON.stringify({
            type: 'dry-run',
            runbook: runbook.id,
            target: resolvedTarget.expression,
            hosts: resolvedTarget.hosts.map((host) => host.name),
            steps: safeSteps,
          })}\n`,
        );
      } else {
        process.stdout.write(`${services.redactor.redact(preview)}\n`);
      }
      return;
    }

    const preset = APPROVAL_MODES[mode];
    services.approvals.setMode(mode);
    const engine = new AgentEngine({
      executor: services.executor,
      approvals: services.approvals,
      redactor: services.redactor,
      hosts: services.hostConfigs,
      getStatus: (host) => services.manager.status(host),
      maxToolIterations: 1,
      maxTokens: 1,
      temperature: 0,
      maxTokensPerTask: 1,
      maxCostUsd: 0,
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      cacheReadCostPerMTok: 0,
      cacheWriteCostPerMTok: 0,
      confirmThreshold: services.config.app.confirmThreshold,
      confirmMultiHost: preset.multiHostConfirmation,
      planFirst: preset.planFirst,
      prepareHosts: async (hosts, signal) => {
        if (services.config.app.connectMode !== 'lazy' || signal.aborted) return;
        const pending = hosts.filter((host) => services.manager.status(host) === 'disconnected');
        if (pending.length === 0) return;
        await Promise.allSettled(pending.map((host) => services.manager.connect(host)));
      },
      tasksDir: tasksDir(),
      onEvent: headlessEventPrinter(flags.has('json')),
    });
    engine.setApprovalPolicy(preset.multiHostConfirmation, preset.planFirst);

    if (!flags.has('json')) {
      process.stderr.write(
        `opsh: runbook ${runbook.id} · ${mode} · ${resolvedTarget.hosts.length} host(s)\n`,
      );
    }
    const task = await engine.runRunbook({
      runbook,
      variables,
      targetExpression: resolvedTarget.expression,
      targetHosts: resolvedTarget.hosts.map((host) => host.name),
      confirmRunbook: false,
    });
    if (flags.has('json')) {
      process.stdout.write(
        `${JSON.stringify({ type: 'result', status: task.status, summary: task.summary ?? '' })}\n`,
      );
    }
    process.exitCode =
      task.status === 'completed' ? 0 : task.status === 'cancelled' ? 130 : 1;
  } finally {
    await services.runs.drain();
    await services.journal.flush();
    await services.manager.shutdown();
  }
}
