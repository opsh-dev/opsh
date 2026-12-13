import process from 'node:process';
import { findAnyModel, modelDisplay } from '../../llm/registry.js';
import { resolveTarget } from '../../core/target.js';
import { isApprovalMode } from '../../safety/modes.js';
import { fail } from '../../startup.js';
import { splitArgs } from '../args.js';
import { headlessEventPrinter } from '../eventPrinter.js';
import type { DaemonClient } from '../../client/client.js';

/**
 * Run one agent task without a TUI. Read-only commands run under the normal
 * policy; modifying, destructive, write, and plan approvals are denied unless
 * the matching flag is passed. Sudo and encrypted keys fail rather than prompt.
 */
export async function cmdExec(args: string[]): Promise<void> {
  const { flags, positional } = splitArgs(args);
  const prompt = positional.join(' ').trim();
  if (!prompt) fail('opsh: usage: opsh exec --target <expr> [options] "<prompt>"');
  const targetFlag = flags.get('target');
  if (typeof targetFlag !== 'string') {
    fail('opsh: exec requires --target <expr>, for example --target web or --target "prod and not db".');
  }
  const modeFlag = flags.get('mode');
  if (modeFlag !== undefined && (typeof modeFlag !== 'string' || !isApprovalMode(modeFlag))) {
    fail('opsh: --mode must be plan or build.');
  }
  const sessionFlag = flags.get('session');
  if (sessionFlag !== undefined && typeof sessionFlag !== 'string') {
    fail('opsh: --session requires a session id. Run "opsh sessions list".');
  }

  if (flags.has('detach') && flags.has('no-daemon')) fail('opsh: --detach needs the daemon; drop --no-daemon.');
  const daemonClient = await pickDaemon(flags);
  if (daemonClient) {
    const { execViaDaemon } = await import('./execDaemon.js');
    await execViaDaemon(daemonClient, {
      prompt,
      target: targetFlag,
      ...(typeof modeFlag === 'string' ? { mode: modeFlag } : {}),
      ...(typeof flags.get('model') === 'string' ? { modelId: flags.get('model') as string } : {}),
      ...(typeof sessionFlag === 'string' ? { sessionId: sessionFlag } : {}),
      approvals: {
        kind: 'headless',
        allowModifying: flags.has('allow-modifying'),
        allowDestructive: flags.has('allow-destructive'),
        allowPlan: flags.has('allow-plan'),
        allowSensitiveRead: flags.has('allow-sensitive-read'),
      },
      json: flags.has('json'),
      detach: flags.has('detach'),
    });
    return;
  }

  const [{ createServices }, { HeadlessApprover, runHeadless }] = await Promise.all([
    import('../../agent/services.js'),
    import('../../agent/headless.js'),
  ]);
  const approver = new HeadlessApprover({
    allowModifying: flags.has('allow-modifying'),
    allowDestructive: flags.has('allow-destructive'),
    allowPlan: flags.has('allow-plan'),
    allowSensitiveRead: flags.has('allow-sensitive-read'),
  });
  const services = await createServices({
    approver,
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

  const configuredMode = services.config.approval.profile;
  const mode =
    typeof modeFlag === 'string' && isApprovalMode(modeFlag) ? modeFlag : configuredMode;
  if (configuredMode === 'plan' && mode !== 'plan') {
    fail('opsh: approval.profile is plan; build mode is locked by configuration.');
  }
  const modelFlag = flags.get('model');
  const model =
    typeof modelFlag === 'string' ? findAnyModel(services.config.llm, modelFlag) : undefined;
  if (typeof modelFlag === 'string' && !model) {
    fail(`opsh: unknown model "${modelFlag}". Run "opsh models list".`);
  }

  let resolved!: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget(targetFlag, services.hostConfigs);
  } catch (error) {
    fail((error as Error).message);
  }
  if (resolved.hosts.length === 0) fail(`opsh: target "${targetFlag}" matched no hosts.`);

  const json = flags.has('json');
  const controller = new AbortController();
  const onSigint = (): void => controller.abort();
  process.once('SIGINT', onSigint);
  const onEvent = headlessEventPrinter(json);
  try {
    if (!json) {
      process.stderr.write(
        `opsh: ${mode} on ${resolved.hosts.length} host(s) · ${model ? modelDisplay(model) : 'configured model'}\n`,
      );
    }
    const { task } = await runHeadless({
      services,
      prompt,
      targetExpression: resolved.expression,
      targetHosts: resolved.hosts.map((host) => host.name),
      mode,
      signal: controller.signal,
      onEvent,
      ...(model ? { model } : {}),
      ...(typeof sessionFlag === 'string' ? { sessionId: sessionFlag } : {}),
    });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ type: 'result', status: task.status, summary: task.summary ?? '', usage: task.usage })}\n`,
      );
    }
    process.exitCode = task.status === 'completed' ? 0 : task.status === 'cancelled' ? 130 : 1;
  } catch (error) {
    process.stderr.write(`opsh: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onSigint);
    await services.runs.drain();
    await services.journal.flush();
    await services.manager.shutdown();
  }
}

/**
 * The daemon client for this run, or `undefined` to run in-process. With no
 * flag a running daemon is used unless `daemon.use` is `never`; `--daemon`
 * and `--detach` start one when none is running.
 */
async function pickDaemon(flags: Map<string, string | true>): Promise<DaemonClient | undefined> {
  if (flags.has('no-daemon')) return undefined;
  const { DaemonUnavailableError, ensureDaemon, findDaemon } = await import('../../client/discovery.js');
  if (flags.has('daemon') || flags.has('detach')) {
    try {
      return await ensureDaemon('exec');
    } catch (error) {
      fail((error as Error).message);
    }
  }
  let client: DaemonClient | undefined;
  try {
    client = await findDaemon('exec');
  } catch (error) {
    if (!(error instanceof DaemonUnavailableError)) throw error;
    process.stderr.write(`${error.message}\nRunning in-process instead.\n`);
    return undefined;
  }
  if (!client) return undefined;
  const { loadConfig } = await import('../../config/loader.js');
  if ((await loadConfig()).config.daemon.use === 'never') {
    client.close();
    return undefined;
  }
  return client;
}
