import fs from 'node:fs/promises';
import process from 'node:process';
import { HeadlessApprover } from '../../agent/headless.js';
import {
  formatRunbookPreview,
  loadRunbook,
  loadRunbooks,
  parseVariableAssignment,
  resolveInvocationTarget,
  resolveVariables,
  validateRunbook,
  validateRunbooks,
  type RunbookDocument,
  type RunbookValidation,
} from '../../agent/runbooks.js';
import {
  hostsByName,
  latestRollout,
  loadRollout,
  parseBatches,
  planBatches,
  resumeVariables,
  rolloutSchema,
  wasInterrupted,
  type RunbookRollout,
  type SavedRollout,
} from '../../agent/rollout.js';
import { classifyRunbookSteps, checkRunbookTargets } from '../../agent/runbookPlan.js';
import { resolveSecretVariables } from '../../agent/runbookSecrets.js';
import { createServices } from '../../agent/services.js';
import { detectionFailureMessage } from '../../core/targetRuntime.js';
import { HEADLESS_SCHEMA_VERSION } from '../../protocol/headless.js';
import { isApprovalMode } from '../../safety/modes.js';
import { RunJournal } from '../../tools/runs/journal.js';
import { isTerminalStatus } from '../../tools/runs/supervisor.js';
import { projectRunbooksDir, runbooksDir, tasksDir } from '../../util/paths.js';
import { fail } from '../../startup.js';
import { UserError } from '../../util/errors.js';
import { parseArgs } from '../args.js';
import { nonInteractivePromptSecret, nonInteractivePrompts } from '../services.js';

function stepLabel(count: number): string {
  return `${count} step${count === 1 ? '' : 's'}`;
}

export interface RunbookValidationJson {
  schemaVersion: typeof HEADLESS_SCHEMA_VERSION;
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
    schemaVersion: HEADLESS_SCHEMA_VERSION,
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

/** opsh died during that run: say where it was, and what it may have left running. */
async function warnInterrupted(saved: SavedRollout): Promise<void> {
  const { partial } = saved.rollout;
  process.stderr.write(
    `opsh: warning: ${saved.id} was interrupted${
      partial.length > 0 ? ` during the batch ${partial.join(', ')}, which runs again from the first step` : ' between batches'
    }.\n`,
  );
  const open = (await new RunJournal().list()).filter(
    (run) => run.taskId === saved.id && (run.status === 'interrupted' || !isTerminalStatus(run.status)),
  );
  for (const run of open) {
    process.stderr.write(
      `opsh: warning: its command may still be running on ${run.host}; stop it with: opsh runs kill ${run.id} --yes\n`,
    );
  }
}

/** Combine `--batch`, `--max-failures`, and `--pause` with the rollout of the file or the resumed task. */
export function rolloutFromFlags(
  flags: ReadonlyMap<string, string | true>,
  base: RunbookRollout | undefined,
): RunbookRollout | undefined {
  const text = (name: string): string | undefined => {
    const value = flags.get(name);
    if (value === true || value === '') throw new UserError(`--${name} requires a value`);
    return value;
  };
  const whole = (name: string): number | undefined => {
    const value = text(name);
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) throw new UserError(`--${name} must be a whole number`);
    return Number(value);
  };
  const batch = text('batch');
  const maxFailures = whole('max-failures');
  const pause = whole('pause');
  const batches = batch !== undefined ? parseBatches(batch) : base?.batches;
  if (!batches) {
    if (maxFailures !== undefined || pause !== undefined) {
      throw new UserError('--max-failures and --pause need --batch or a rollout in the runbook');
    }
    return undefined;
  }
  const parsed = rolloutSchema.safeParse({
    ...base,
    batches,
    ...(maxFailures !== undefined ? { max_failures: maxFailures } : {}),
    ...(pause !== undefined ? { pause } : {}),
  });
  if (!parsed.success) throw new UserError('--pause must be at most 86400 seconds');
  return parsed.data;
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
  let runbook = await loadRunbook(id);
  let parsedArgs;
  try {
    parsedArgs = parseArgs(args.slice(2), { repeatable: ['set'] });
  } catch (error) {
    fail(`opsh: ${(error as Error).message}`);
  }
  const { flags, positional } = parsedArgs;
  const sets = parsedArgs.repeatable.get('set') ?? [];
  if (positional.length > 0) {
    fail(`opsh: unexpected argument "${positional[0]}". Use --set name=value for variables.`);
  }
  let saved: SavedRollout | undefined;
  const resumeFlag = flags.get('resume');
  if (resumeFlag !== undefined) {
    if (typeof resumeFlag !== 'string') fail('opsh: --resume requires a task id, or "latest".');
    if (flags.has('target')) fail('opsh: --resume uses the hosts of the earlier task; leave out --target.');
    try {
      const taskId = resumeFlag === 'latest' ? await latestRollout(runbook.id, tasksDir()) : resumeFlag;
      saved = await loadRollout(taskId, tasksDir());
      if (wasInterrupted(saved)) await warnInterrupted(saved);
    } catch (error) {
      fail(`opsh: ${(error as Error).message}`);
    }
  }
  try {
    const rollout = rolloutFromFlags(flags, saved?.rollout.settings ?? runbook.rollout);
    if (rollout) runbook = { ...runbook, rollout };
  } catch (error) {
    fail(`opsh: ${(error as Error).message}`);
  }
  const targetFlag = saved?.targetExpression ?? flags.get('target');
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
  let variables: Record<string, string>;
  try {
    variables = resolveVariables(
      runbook,
      saved ? resumeVariables(saved, runbook, assignments) : assignments,
    );
  } catch (error) {
    fail(`opsh: ${(error as Error).message}`);
  }
  const completedHosts = saved?.rollout.done ?? [];
  let secretVariables: Record<string, string> = {};
  if (!flags.has('dry-run')) {
    try {
      secretVariables = await resolveSecretVariables(runbook, {
        env: process.env,
        ...(flags.has('allow-secret-command')
          ? { authorizeCommand: async () => true }
          : {}),
      });
    } catch (error) {
      fail((error as Error).message);
    }
  }
  const allow = {
    allowModifying: flags.has('allow-modifying'),
    allowDestructive: flags.has('allow-destructive'),
    allowPlan: flags.has('allow-plan'),
    allowSensitiveRead: flags.has('allow-sensitive-read'),
  };

  if (!flags.has('dry-run')) {
    // A real run goes to a server, like `opsh exec`: the shared daemon when
    // one runs, otherwise a private server in this process.
    const [{ runExec }, { connectExecServer }] = await Promise.all([
      import('./execRun.js'),
      import('../taskServer.js'),
    ]);
    await runExec(
      {
        task: {
          kind: 'runbook',
          runbook,
          variables,
          ...(Object.keys(secretVariables).length > 0 ? { secretVariables } : {}),
          ...(saved ? { resume: { targetHosts: saved.targetHosts, completedHosts } } : {}),
        },
        target: targetFlag,
        ...(typeof modeFlag === 'string' ? { mode: modeFlag } : {}),
        approvals: { kind: 'headless', ...allow },
        json: flags.has('json'),
        detach: false,
      },
      () => connectExecServer(flags),
    );
    return;
  }

  const services = await createServices({
    approver: new HeadlessApprover(allow),
    prompts: nonInteractivePrompts(),
    promptSecret: nonInteractivePromptSecret(),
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
    const resolvedTarget = saved
      ? { expression: targetFlag, hosts: hostsByName(saved.targetHosts, services.hostConfigs) }
      : resolveInvocationTarget(services.hostConfigs, { expression: targetFlag });
    if (resolvedTarget.hosts.length === 0) {
      fail(`opsh: runbook "${runbook.id}" target resolved to zero hosts.`);
    }
    const allHosts = resolvedTarget.hosts.map((host) => host.name);
    const completed = new Set(completedHosts);
    const pendingHosts = resolvedTarget.hosts.filter((host) => !completed.has(host.name));
    const targetNames = pendingHosts.map((host) => host.name);
    if (pendingHosts.some((host) => host.platform === 'auto')) {
      const autoNames = pendingHosts
        .filter((host) => host.platform === 'auto')
        .map((host) => host.name);
      await services.targets.ensureConnected(autoNames);
      const detection = await services.targets.detect(targetNames, {
        taskId: `runbook-${runbook.id}`,
        prompt: `/runbook ${runbook.id}`,
      });
      if (detection.unresolved.length > 0) {
        fail(`opsh: ${detectionFailureMessage(detection.unresolved)}`);
      }
      const pendingDetection = targetNames.filter((host) => services.targets.needsDetection(host));
      if (pendingDetection.length > 0) {
        fail(
          `opsh: could not detect the platform of ${pendingDetection.join(', ')}. Connect the host or set platform manually.`,
        );
      }
    }
    const targetCheck = checkRunbookTargets(services.targets, targetNames);
    if (!targetCheck.ok) fail(`opsh: ${targetCheck.reason}`);
    const steps = classifyRunbookSteps({
      runbook,
      variables,
      targets: services.targets,
      targetHosts: allHosts,
      completedHosts: completed,
      shell: targetCheck.shell,
      classifier: services.executor.options.classifier,
    });
    const { rollout } = runbook;
    const batches = rollout ? planBatches(targetNames, rollout.batches, allHosts.length) : [];
    const preview = formatRunbookPreview(
      runbook,
      resolvedTarget.expression,
      targetNames,
      steps,
      rollout ? { rollout, batches, completedHosts } : undefined,
    );

    const safeSteps = steps.map((step) => ({
      ...step,
      command: services.redactor.redact(step.command),
    }));
    if (flags.has('json')) {
      process.stdout.write(
        `${JSON.stringify({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: 'dry-run',
          runbook: runbook.id,
          target: resolvedTarget.expression,
          hosts: targetNames,
          ...(rollout
            ? {
                rollout: {
                  batches,
                  maxFailures: rollout.max_failures ?? 0,
                  pause: rollout.pause ?? 0,
                },
              }
            : {}),
          steps: safeSteps,
        })}\n`,
      );
    } else {
      process.stdout.write(`${services.redactor.redact(preview)}\n`);
    }
  } finally {
    await services.runs.drain();
    await services.journal.flush();
    await services.manager.shutdown();
  }
}
