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
  validateRunbook,
  validateRunbooks,
  type RenderedRunbookStep,
  type RunbookDocument,
  type RunbookValidation,
} from '../../agent/runbooks.js';
import { createServices } from '../../agent/services.js';
import { mixedFamilyError, profileForHostName, profileLabel, type TargetProfile } from '../../core/profile.js';
import { detectionFailureMessage } from '../../agent/targetDetection.js';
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
  classifier: { classify(command: string, profile?: TargetProfile): { level: RenderedRunbookStep['risk'] } },
): RenderedRunbookStep[] {
  const targetProfiles = targetHosts.map((host) => profileForHostName(host, hostConfigs));
  const unsupported = targetProfiles.find((profile) => !profile.supportsExec);
  if (unsupported) fail(`opsh: ${profileLabel(unsupported)} has no command execution; runbook cannot run there.`);
  const familyError = mixedFamilyError(targetProfiles);
  if (familyError) fail(`opsh: ${familyError}`);
  const shell =
    targetProfiles[0]!.family === 'windows'
      ? 'powershell'
      : targetProfiles[0]!.family === 'vendor'
        ? 'vendor'
        : 'sh';
  const rank = { 'read-only': 0, modifying: 1, destructive: 2 } as const;
  return runbook.steps.map((step) => {
    const command = renderCommand(step.command, variables, shell);
    const hosts = resolveStepHosts(step, hostConfigs, targetHosts);
    const assessments = hosts.map((host) =>
      classifier.classify(command, profileForHostName(host, hostConfigs)),
    );
    const base = assessments.reduce((best, next) =>
      rank[next.level] > rank[best.level] ? next : best,
    );
    return {
      name: step.name,
      command,
      hosts,
      risk: step.sudo === true && base.level === 'read-only' ? 'modifying' : base.level,
      sudo: step.sudo === true,
    };
  });
}

function stepLabel(count: number): string {
  return `${count} step${count === 1 ? '' : 's'}`;
}

export interface RunbookValidationJson {
  type: 'runbook-validate';
  ok: boolean;
  runbooks: Array<{
    id: string;
    name: string;
    path: string;
    source: RunbookDocument['source'];
    steps: number;
    variables: string[];
  }>;
  issues: Array<{ id?: string; path?: string; message: string }>;
}

export function runbookValidationJson(
  validation: RunbookValidation,
): RunbookValidationJson {
  return {
    type: 'runbook-validate',
    ok: validation.ok,
    runbooks: validation.runbooks.map((runbook) => ({
      id: runbook.id,
      name: runbook.name,
      path: runbook.path,
      source: runbook.source,
      steps: runbook.steps.length,
      variables: Object.keys(runbook.variables),
    })),
    issues: validation.issues.map((issue) => ({
      ...(issue.id !== undefined ? { id: issue.id } : {}),
      ...(issue.path !== undefined ? { path: issue.path } : {}),
      message: issue.message,
    })),
  };
}

export function formatRunbookValidation(
  validation: RunbookValidation,
  scoped = false,
): { stdout: string[]; stderr: string[] } {
  if (scoped) {
    const runbook = validation.runbooks[0];
    if (runbook) {
      return {
        stdout: [
          `opsh: runbook "${runbook.id}" is valid (${stepLabel(runbook.steps.length)}).`,
        ],
        stderr: [],
      };
    }
    return {
      stdout: [],
      stderr: validation.issues.map((issue) => {
        const detail = issue.path ? `${issue.path}: ${issue.message}` : issue.message;
        return `opsh: runbook "${issue.id ?? ''}" could not be validated: ${detail}`;
      }),
    };
  }

  if (validation.runbooks.length === 0 && validation.issues.length === 0) {
    return {
      stdout: [`opsh: no runbooks found (${runbooksDir()} or ${projectRunbooksDir()}).`],
      stderr: [],
    };
  }

  const idWidth = Math.max(0, ...validation.runbooks.map((runbook) => runbook.id.length));
  const stdout = validation.runbooks.map(
    (runbook) =>
      `valid    ${runbook.id.padEnd(idWidth)}  ${stepLabel(runbook.steps.length)}  ${runbook.path}`,
  );
  const stderr = validation.issues.map((issue) => {
    const label = issue.id ?? '(unknown)';
    const where = issue.path ? `${issue.path}: ` : '';
    return `invalid  ${label}  ${where}${issue.message}`;
  });
  const valid = validation.runbooks.length;
  const invalid = validation.issues.length;
  const summary = [`${valid} runbook${valid === 1 ? '' : 's'} valid`];
  if (invalid > 0) summary.push(`${invalid} invalid`);
  stdout.push(`opsh: ${summary.join(', ')}`);
  return { stdout, stderr };
}

function writeRunbookValidation(
  validation: RunbookValidation,
  json: boolean,
  scoped: boolean,
): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(runbookValidationJson(validation))}\n`);
    return;
  }
  const report = formatRunbookValidation(validation, scoped);
  for (const line of report.stderr) process.stderr.write(`${line}\n`);
  for (const line of report.stdout) process.stdout.write(`${line}\n`);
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

  if (sub === 'validate') {
    const rest = args.slice(1);
    const json = rest.includes('--json');
    const unknown = rest.find((arg) => arg.startsWith('--') && arg !== '--json');
    if (unknown) fail(`opsh: unknown validate option "${unknown}".`);
    const positional = rest.filter((arg) => !arg.startsWith('--'));
    if (positional.length > 1) fail('opsh: usage: opsh runbook validate [id] [--json]');
    const id = positional[0];
    const validation = id ? await validateRunbook(id) : await validateRunbooks();
    writeRunbookValidation(validation, json, Boolean(id));
    process.exitCode = validation.ok ? 0 : 1;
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
    fail('opsh: usage: opsh runbook [list|show <id>|validate [id]|run <id> [options]]');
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
      allowSensitiveRead: flags.has('allow-sensitive-read'),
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
    if (resolvedTarget.hosts.some((host) => host.platform === 'auto')) {
      const pending = resolvedTarget.hosts.filter(
        (host) => services.manager.status(host.name) === 'disconnected',
      );
      await Promise.allSettled(pending.map((host) => services.manager.connect(host.name)));
      const detection = await services.detectTargets(
        resolvedTarget.hosts.map((host) => host.name),
        { taskId: `runbook-${runbook.id}`, prompt: `/runbook ${runbook.id}` },
      );
      if (detection.unresolved.length > 0) fail(`opsh: ${detectionFailureMessage(detection.unresolved)}`);
      const pendingDetection = resolvedTarget.hosts.filter(
        (host) => host.platform === 'auto' && !host.resolvedPlatform,
      );
      if (pendingDetection.length > 0) {
        fail(
          `opsh: could not detect the platform of ${pendingDetection
            .map((host) => host.name)
            .join(', ')}. Connect the host or set platform manually.`,
        );
      }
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
      detectTargets: (hosts, context, signal) => services.detectTargets(hosts, context, signal),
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
