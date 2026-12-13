import process from 'node:process';
import { SessionStore } from '../../agent/session.js';
import type { DaemonClient } from '../../client/client.js';
import { loadConfig, loadHostsFile, loadProjectHosts, mergeHosts } from '../../config/loader.js';
import { resolveTarget } from '../../core/target.js';
import type { HeadlessApprovals } from '../../protocol/types.js';
import { isApprovalMode } from '../../safety/modes.js';
import { fail } from '../../startup.js';
import { exitCodeFor, followRun } from '../daemonRun.js';

export interface DaemonExecOptions {
  prompt: string;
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
 * `opsh exec` through the daemon. The daemon applies the same flag-based,
 * fail-closed consent as an in-process run; a session's context is read here
 * and sent along, and the session file is not changed, as before.
 */
export async function execViaDaemon(client: DaemonClient, options: DaemonExecOptions): Promise<void> {
  const cwd = process.cwd();
  const { config } = await loadConfig({ cwd });
  const mode = options.mode && isApprovalMode(options.mode) ? options.mode : config.approval.profile;
  if (config.approval.profile === 'plan' && mode !== 'plan') {
    client.close();
    fail('opsh: approval.profile is plan; build mode is locked by configuration.');
  }
  const hosts = mergeHosts((await loadHostsFile()).hosts, await loadProjectHosts(cwd));
  let resolved!: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget(options.target, hosts);
  } catch (error) {
    client.close();
    fail((error as Error).message);
  }
  if (resolved.hosts.length === 0) {
    client.close();
    fail(`opsh: target "${options.target}" matched no hosts.`);
  }
  let context;
  if (options.sessionId) {
    const session = await new SessionStore().load(options.sessionId);
    if (!session) {
      client.close();
      fail(`opsh: session "${options.sessionId}" was not found.`);
    }
    context = session.context;
  }

  let run;
  try {
    run = await client.request('run.start', {
      kind: 'prompt',
      prompt: options.prompt,
      cwd,
      targetExpression: resolved.expression,
      targetHosts: resolved.hosts.map((host) => host.name),
      mode,
      ...(options.modelId ? { modelId: options.modelId } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(context ? { context } : {}),
      approvals: options.approvals,
    });
  } catch (error) {
    client.close();
    fail(`opsh: ${(error as Error).message}`);
  }

  if (options.detach) {
    process.stdout.write(options.json ? `${JSON.stringify({ type: 'started', run })}\n` : `${run.id}\n`);
    if (!options.json) {
      process.stderr.write(`opsh: running in the daemon. Follow with "opsh daemon follow ${run.id}".\n`);
    }
    client.close();
    return;
  }

  if (!options.json) {
    process.stderr.write(`opsh: ${mode} on ${resolved.hosts.length} host(s) · daemon run ${run.id}\n`);
  }
  // Ctrl+C cancels, as it does in-process; the daemon finishes the cancellation.
  const onSigint = (): void => {
    void client.request('run.cancel', { runId: run.id }).catch(() => {});
  };
  process.once('SIGINT', onSigint);
  try {
    const result = await followRun(client, run.id, { json: options.json, interactive: false, attach: false });
    if (options.json) {
      const task = result.task;
      process.stdout.write(
        `${JSON.stringify({ type: 'result', status: task?.status ?? result.run.status, summary: task?.summary ?? '', usage: task?.usage })}\n`,
      );
    }
    if (result.run.error) process.stderr.write(`opsh: ${result.run.error}\n`);
    process.exitCode = exitCodeFor(result.run.status);
  } catch (error) {
    process.stderr.write(`opsh: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onSigint);
    client.close();
  }
}
