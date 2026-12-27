import process from 'node:process';
import { SessionStore } from '../../agent/session.js';
import type { ConversationContextSnapshot } from '../../schema/session.js';
import { loadConfig } from '../../config/loader.js';
import { hostsByName } from '../../agent/rollout.js';
import { resolveTarget } from '../../core/target.js';
import { findAnyModel, modelDisplay } from '../../llm/registry.js';
import type { RunbookDocument } from '../../agent/runbooks.js';
import type { HeadlessApprovals, RunInfo, RunRequest } from '../../protocol/types.js';
import {
  headlessResultRecord,
  headlessStartedRecord,
  serializeHeadlessRecord,
} from '../../protocol/headless.js';
import { Redactor } from '../../safety/redaction.js';
import { isApprovalMode } from '../../safety/modes.js';
import { fail } from '../../startup.js';
import { exitCodeFor, followRun, resultSeqAfter } from '../daemonRun.js';
import { loadHostInventory } from '../services.js';
import type { TaskServer } from '../taskServer.js';

export type ExecTask =
  | { kind: 'prompt'; prompt: string }
  | {
      kind: 'runbook';
      runbook: RunbookDocument;
      variables: Record<string, string>;
      secretVariables?: Record<string, string>;
      /** Finish an earlier rollout: its exact hosts, and those already done. */
      resume?: { targetHosts: string[]; completedHosts: string[] };
    };

export interface ExecOptions {
  task: ExecTask;
  target: string;
  mode?: string;
  modelId?: string;
  sessionId?: string;
  approvals: HeadlessApprovals;
  json: boolean;
  /** Start the run and return its id instead of streaming it. */
  detach: boolean;
}

/**
 * `opsh exec` and `opsh runbook run`: validate locally, then run the task in a
 * server (the shared daemon or a private one) with flag-based, fail-closed
 * consent. A session's context is read here and sent along; the session file
 * is not changed.
 */
export async function runExec(options: ExecOptions, connect: () => Promise<TaskServer>): Promise<void> {
  const cwd = process.cwd();
  const { config } = await loadConfig({ cwd });
  const redactor = new Redactor(config.app.redactionPatterns);
  const mode = options.mode && isApprovalMode(options.mode) ? options.mode : config.approval.profile;
  if (config.approval.profile === 'plan' && mode !== 'plan') {
    fail('opsh: approval.profile is plan; build mode is locked by configuration.');
  }
  const model = options.modelId ? findAnyModel(config.llm, options.modelId) : undefined;
  if (options.modelId && !model) fail(`opsh: unknown model "${options.modelId}". Run "opsh models list".`);
  const { hosts } = await loadHostInventory(cwd);
  const task = options.task;
  const resume = task.kind === 'runbook' ? task.resume : undefined;
  let resolved: Pick<ReturnType<typeof resolveTarget>, 'expression' | 'hosts'>;
  try {
    resolved = resume
      ? { expression: options.target, hosts: hostsByName(resume.targetHosts, hosts) }
      : resolveTarget(options.target, hosts);
  } catch (error) {
    fail((error as Error).message);
  }
  if (resolved.hosts.length === 0) fail(`opsh: target "${options.target}" matched no hosts.`);
  let context: ConversationContextSnapshot | undefined;
  if (options.sessionId) {
    const session = await new SessionStore().load(options.sessionId);
    if (!session) fail(`opsh: session "${options.sessionId}" was not found.`);
    context = session.context;
  }

  let server: TaskServer;
  try {
    server = await connect();
  } catch (error) {
    fail((error as Error).message);
  }
  const { client } = server;
  let run: RunInfo;
  try {
    const base = {
      cwd,
      targetExpression: resolved.expression,
      targetHosts: resolved.hosts.map((host) => host.name),
      mode,
      ...(options.modelId ? { modelId: options.modelId } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(context ? { context } : {}),
      approvals: options.approvals,
    };
    const request: RunRequest =
      task.kind === 'prompt'
        ? { ...base, kind: 'prompt', prompt: task.prompt }
        : {
            ...base,
            kind: 'runbook',
            runbook: task.runbook,
            variables: task.variables,
            ...(task.secretVariables && Object.keys(task.secretVariables).length > 0
              ? { secretVariables: task.secretVariables }
              : {}),
            confirmRunbook: false,
            ...(resume ? { completedHosts: resume.completedHosts } : {}),
          };
    run = await client.request('run.start', request);
  } catch (error) {
    await server.close();
    fail(`opsh: ${(error as Error).message.replace(/^opsh: /, '')}`);
  }

  if (options.detach) {
    process.stdout.write(
      options.json
        ? serializeHeadlessRecord(headlessStartedRecord(run), redactor)
        : `${run.id}\n`,
    );
    if (!options.json) {
      process.stderr.write(`opsh: running in the daemon. Follow with "opsh daemon follow ${run.id}".\n`);
    }
    await server.close();
    return;
  }

  if (options.json) {
    process.stdout.write(serializeHeadlessRecord(headlessStartedRecord(run), redactor));
  }

  if (!options.json) {
    const where = server.shared ? ` · daemon run ${run.id}` : '';
    const what =
      task.kind === 'runbook'
        ? `runbook ${task.runbook.id} · ${mode} · ${resolved.hosts.length - (resume?.completedHosts.length ?? 0)} host(s)`
        : `${mode} on ${resolved.hosts.length} host(s) · ${model ? modelDisplay(model) : 'configured model'}`;
    process.stderr.write(`opsh: ${what}${where}\n`);
  }
  // Ctrl+C cancels; the server stops the remote commands and finishes the run.
  const onSigint = (): void => {
    void client.request('run.cancel', { runId: run.id }).catch(() => {});
  };
  process.once('SIGINT', onSigint);
  try {
    const result = await followRun(client, run.id, {
      json: options.json,
      interactive: false,
      run,
      redactor,
    });
    const exitCode = exitCodeFor(result.run.status);
    if (options.json) {
      process.stdout.write(
        serializeHeadlessRecord(
          headlessResultRecord({
            run: result.run,
            ...(result.task ? { task: result.task } : {}),
            seq: result.lastSeq + 1,
            exitCode,
          }),
          redactor,
        ),
      );
    }
    if (result.run.error) process.stderr.write(`opsh: ${result.run.error.replace(/^opsh: /, '')}\n`);
    process.exitCode = exitCode;
  } catch (error) {
    const message = redactor.redact((error as Error).message);
    if (options.json) {
      const failedRun: RunInfo = { ...run, status: 'failed', error: message };
      process.stdout.write(
        serializeHeadlessRecord(
          headlessResultRecord({ run: failedRun, seq: resultSeqAfter(error), exitCode: 1 }),
          redactor,
        ),
      );
    }
    process.stderr.write(`opsh: ${message}\n`);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onSigint);
    await server.close();
  }
}
