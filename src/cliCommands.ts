import process from 'node:process';
import { ensureInitialConfigFiles, loadConfig, loadHostsFile, loadProjectHosts, mergeHosts, saveHostsFile } from './config/loader.js';
import { importSshConfig } from './config/sshConfig.js';
import { configDir, hostsPath, rulesDir, auditPath, statePath, sessionsDir, runsDir } from './util/paths.js';
import { loadState, saveState } from './config/state.js';
import { availableModels, findAnyModel, modelApiKeyEnv, modelDisplay, modelKeySource, pickInitialModel } from './llm/registry.js';
import { loadCredentials } from './llm/credentials.js';
import { loadModelCatalog } from './llm/catalogSource.js';
import { removeModelFromConfig } from './config/modelConfig.js';
import { resolveModel } from './llm/presets.js';
import { tailAuditFile } from './safety/audit.js';
import { SessionStore } from './agent/session.js';
import type { AgentEvent } from './agent/types.js';
import { resolveTarget } from './core/target.js';
import { isApprovalMode } from './safety/modes.js';
import type { RemoteTerminal } from './ssh/terminal.js';
import { fail } from './startup.js';
import type { AuthMethod, HostConfig } from './config/types.js';

export async function cmdHostsImport(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const update = args.includes('--update');
  const imported = await importSshConfig();
  const file = await loadHostsFile();
  const byName = new Map(file.hosts.map((host) => [host.name, host]));
  let added = 0;
  let updated = 0;
  for (const host of imported.hosts) {
    if (byName.has(host.name) && !update) continue;
    if (byName.has(host.name)) updated++;
    else added++;
    byName.set(host.name, host);
  }
  const hosts = [...byName.values()];
  await saveHostsFile(hosts, file.groups ?? []);
  process.stdout.write(
    `opsh: imported ${imported.hosts.length} concrete host(s) from ~/.ssh/config (${added} added, ${updated} updated, ${hosts.length} total).\n`,
  );
  if (imported.skipped.length) process.stdout.write(`opsh: skipped wildcard entries: ${imported.skipped.join(', ')}\n`);
  process.stdout.write(`opsh: wrote ${hostsPath()}\n`);
}

function parseFlags(args: string[]): Map<string, string | true> {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(key, next);
      i++;
    } else {
      flags.set(key, true);
    }
  }
  return flags;
}

/** Split flags from the positional prompt, keeping flag values out of the prompt. */
function splitArgs(args: string[]): { flags: Map<string, string | true>; positional: string[] } {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags.set(key, next);
        i++;
      } else {
        flags.set(key, true);
      }
      continue;
    }
    positional.push(arg);
  }
  return { flags, positional };
}

export async function cmdHostsAdd(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const flags = parseFlags(args);
  const name = flags.get('name');
  const address = flags.get('address');
  const user = flags.get('user');
  if (typeof name !== 'string' || typeof address !== 'string' || typeof user !== 'string') {
    fail('opsh: hosts add requires --name, --address, and --user. See "opsh --help".');
  }
  const portText = flags.get('port');
  const port = typeof portText === 'string' ? Number(portText) : 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`opsh: invalid port "${String(portText)}"`);
  let auth: AuthMethod = { type: 'agent' };
  const key = flags.get('key');
  if (typeof key === 'string') auth = { type: 'key', keyPath: key };
  else if (flags.has('password')) auth = { type: 'password' };
  else if (flags.has('keyboard-interactive')) auth = { type: 'keyboard-interactive' };
  else if (flags.has('agent')) auth = { type: 'agent' };

  const file = await loadHostsFile();
  const host: HostConfig = {
    name,
    address,
    port,
    user,
    auth,
    tags: String(flags.get('tags') ?? '')
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    ...(typeof flags.get('group') === 'string' ? { group: String(flags.get('group')) } : {}),
    ...(typeof flags.get('proxy-jump') === 'string' ? { proxyJump: String(flags.get('proxy-jump')) } : {}),
  };
  const index = file.hosts.findIndex((entry) => entry.name === name);
  if (index >= 0) file.hosts[index] = host;
  else file.hosts.push(host);
  await saveHostsFile(file.hosts, file.groups ?? []);
  process.stdout.write(`opsh: ${index >= 0 ? 'updated' : 'added'} host ${name} in ${hostsPath()}\n`);
}

export async function cmdHostsRemove(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const name = args[0];
  if (!name) fail('opsh: usage: opsh hosts remove <name>');
  const file = await loadHostsFile();
  const next = file.hosts.filter((host) => host.name !== name);
  if (next.length === file.hosts.length) fail(`opsh: no host named "${name}" in ${hostsPath()}`);
  await saveHostsFile(next, file.groups ?? []);
  process.stdout.write(`opsh: removed host ${name}\n`);
}

export async function cmdHostsList(): Promise<void> {
  await ensureInitialConfigFiles();
  const loaded = await loadConfig({ initialize: false });
  const user = await loadHostsFile();
  const hosts = mergeHosts(user.hosts, await loadProjectHosts());
  if (hosts.length === 0) {
    process.stdout.write(`opsh: no hosts configured in ${hostsPath()}. Run "opsh hosts import".\n`);
    return;
  }
  for (const host of hosts) {
    const auth = host.auth.type;
    process.stdout.write(
      `${host.name.padEnd(18)} ${`${host.user}@${host.address}:${host.port}`.padEnd(36)} ${auth.padEnd(20)} tags=${host.tags.join(',') || '-'} group=${host.group ?? '-'}${
        host.proxyJump ? ` jump=${host.proxyJump}` : ''
      }\n`,
    );
  }
  if (loaded.projectFile) process.stdout.write(`opsh: project overrides active from ${loaded.projectFile}\n`);
}

export async function cmdModels(args: string[]): Promise<void> {
  if (args[0] === 'remove') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh models remove <id>');
    const result = await removeModelFromConfig(id);
    if (!result.removed) {
      if (result.reason === 'project') {
        fail(`opsh: model "${id}" is defined in ${result.file}. Edit that file to remove it.`);
      }
      fail(
        `opsh: model "${id}" is not defined under llm.models. Catalog models are removed by disconnecting the provider in /models.`,
      );
    }
    process.stdout.write(`opsh: removed model "${id}" from ${result.file}\n`);
    return;
  }
  await ensureInitialConfigFiles();
  await loadCredentials();
  const catalogStatus = await loadModelCatalog();
  const loaded = await loadConfig({ initialize: false });
  const state = await loadState();
  const models = availableModels(loaded.config.llm);
  const active = pickInitialModel(loaded.config.llm, state.activeModel);
  if (catalogStatus.source === 'fallback' || catalogStatus.source === 'empty') {
    const detail = catalogStatus.error ? ` ${catalogStatus.error}` : '';
    const fallback =
      catalogStatus.source === 'empty'
        ? 'No bundled defaults are available.'
        : 'Showing bundled model defaults.';
    process.stderr.write(
      `opsh: could not load the models.dev catalog.${detail} ${fallback} Add other models under llm.models in ${configDir()}/config.yaml.\n`,
    );
  }
  if (args[0] === 'use') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh models use <id>');
    if (!findAnyModel(loaded.config.llm, id)) {
      fail(`opsh: no configured or preset model with id "${id}". Run "opsh models list".`);
    }
    await saveState({ ...state, activeModel: id });
    process.stdout.write(`opsh: active model set to "${id}" (${statePath()})\n`);
    return;
  }
  if (args[0] !== undefined && args[0] !== 'list') {
    fail('opsh: usage: opsh models [list|use <id>|remove <id>]');
  }
  if (models.length === 0) {
    process.stdout.write(
      `opsh: no models configured. Use /models in the TUI to pick a provider preset, or add llm.models entries to ${configDir()}/config.yaml (see README.md).\n`,
    );
    if (active) process.stdout.write(`opsh: active preset model: ${modelDisplay(active)}\n`);
    return;
  }
  for (const raw of models) {
    const model = resolveModel(raw, loaded.config.llm);
    const keyEnv = modelApiKeyEnv(model);
    const status = modelKeySource(model);
    const keyState =
      status === 'env'
        ? 'key=set'
        : status === 'stored'
          ? 'key=stored'
          : status === 'missing'
            ? `key=MISSING(${keyEnv})`
            : 'key=none';
    process.stdout.write(
      `${model.id === active?.id ? '*' : ' '} ${model.id.padEnd(18)} ${model.provider.padEnd(18)} ${model.model.padEnd(28)} ${keyState}${model.baseURL ? `  ${model.baseURL}` : ''}\n`,
    );
  }
  process.stdout.write(`opsh: active model: ${modelDisplay(active)}\n`);
}

export async function cmdAudit(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  if (args[0] !== 'tail') fail('opsh: usage: opsh audit tail [--follow] [--json]');
  const follow = args.includes('--follow');
  const json = args.includes('--json');
  let count = 0;
  for await (const line of tailAuditFile(auditPath(), follow)) {
    count++;
    if (json) {
      process.stdout.write(`${line}\n`);
    } else {
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        process.stdout.write(
          `${String(entry.ts)}  ${String(entry.host).padEnd(16)} ${String(entry.risk).padEnd(12)} exit=${String(entry.exitCode)} ${String(
            entry.durationMs,
          )}ms  task=${String(entry.taskId)}\n    $ ${String(entry.command)}\n`,
        );
      } catch {
        process.stdout.write(`${line}\n`);
      }
    }
  }
  if (!follow && count === 0) process.stdout.write(`opsh: no audit entries yet (${auditPath()}).\n`);
}

export async function cmdSessions(args: string[]): Promise<void> {
  const store = new SessionStore();
  const sub = args[0] ?? 'list';
  if (sub === 'list') {
    const sessions = await store.list();
    if (sessions.length === 0) {
      process.stdout.write(`opsh: no saved sessions (${sessionsDir()}).\n`);
      return;
    }
    for (const [index, session] of sessions.entries()) {
      const when = session.updatedAt.slice(0, 16).replace('T', ' ');
      const turns = `${session.turns} turn${session.turns === 1 ? '' : 's'}`.padEnd(9);
      process.stdout.write(
        `${index === 0 ? '*' : ' '} ${session.id.padEnd(26)} ${when}  ${turns} ${session.title}\n`,
      );
    }
    process.stdout.write(`opsh: ${sessions.length} session${sessions.length === 1 ? '' : 's'} in ${sessionsDir()}\n`);
    return;
  }
  if (sub === 'export') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh sessions export <id>');
    const session = await store.load(id);
    if (!session) fail(`opsh: session "${id}" was not found.`);
    process.stdout.write(`${JSON.stringify(session, null, 2)}\n`);
    return;
  }
  if (sub === 'remove' || sub === 'rm') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh sessions remove <id>');
    if (!(await store.remove(id))) fail(`opsh: session "${id}" was not found.`);
    process.stdout.write(`opsh: removed session ${id}\n`);
    return;
  }
  fail('opsh: usage: opsh sessions [list|export <id>|remove <id>]');
}

export async function cmdRuns(args: string[]): Promise<void> {
  const { RunJournal } = await import('./tools/runs/journal.js');
  const journal = new RunJournal();
  await journal.reconcile();
  await journal.prune();
  const sub = args[0] ?? 'list';
  if (sub === 'list') {
    const records = await journal.list();
    if (records.length === 0) {
      process.stdout.write(`opsh: no recorded runs (${runsDir()}).\n`);
      return;
    }
    for (const record of records) {
      const when = record.startedAt.slice(0, 19).replace('T', ' ');
      const pid = record.pid === undefined ? '-' : String(record.pid);
      process.stdout.write(
        `${record.id.padEnd(28)} ${when}  ${record.status.padEnd(11)} ${record.host.padEnd(16)} pid=${pid.padEnd(7)} ${record.command}\n`,
      );
    }
    process.stdout.write(`opsh: ${records.length} run${records.length === 1 ? '' : 's'} in ${runsDir()}\n`);
    return;
  }
  if (sub === 'show') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh runs show <id>');
    const record = (await journal.list()).find((entry) => entry.id === id);
    if (!record) fail(`opsh: run "${id}" was not found.`);
    process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
    return;
  }
  if (sub === 'kill') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh runs kill <id> --yes');
    const flags = parseFlags(args.slice(2));
    const record = (await journal.list()).find((entry) => entry.id === id);
    if (!record) fail(`opsh: run "${id}" was not found.`);
    if (
      record.status === 'exited' ||
      record.status === 'failed' ||
      record.status === 'timeout' ||
      record.status === 'killed'
    ) {
      process.stdout.write(`opsh: run ${id} already ended with status ${record.status}.\n`);
      return;
    }
    if (record.pid === undefined) fail(`opsh: run ${id} has no recorded pid; it cannot be killed safely.`);
    if (!flags.has('yes')) {
      process.stdout.write(
        `opsh: would kill run ${id} on ${record.host} (pid ${record.pid}).\n  $ ${record.command}\n  re-run with --yes to confirm.\n`,
      );
      return;
    }
    const loaded = await loadConfig();
    const file = await loadHostsFile();
    const projectHosts = await loadProjectHosts();
    const hostConfigs = mergeHosts(file.hosts, projectHosts);
    if (!hostConfigs.some((entry) => entry.name === record.host)) {
      fail(`opsh: host "${record.host}" is not configured; cannot reach the run.`);
    }
    const prompts = {
      password: async (name: string): Promise<string> => {
        throw new Error(`opsh: ${name} needs an SSH password; start opsh interactively instead.`);
      },
      passphrase: async (name: string, keyPath: string): Promise<string> => {
        throw new Error(`opsh: ${keyPath} needs a passphrase for ${name}; start opsh interactively instead.`);
      },
    };
    const [{ ConnectionManager }, { AuditLog }, { Redactor }] = await Promise.all([
      import('./ssh/manager.js'),
      import('./safety/audit.js'),
      import('./safety/redaction.js'),
    ]);
    const manager = new ConnectionManager({
      hosts: hostConfigs,
      app: loaded.config.app,
      ssh: loaded.config.ssh,
      prompts,
    });
    const pid = record.pid;
    const killCommand = `kill -TERM -- -${pid} 2>/dev/null || kill -TERM ${pid} 2>/dev/null; sleep 0.3; kill -KILL -- -${pid} 2>/dev/null || kill -KILL ${pid} 2>/dev/null`;
    const result = await (async () => {
      try {
        await manager.connect(record.host);
        return await manager.exec(record.host, killCommand, { timeoutMs: 10_000 });
      } finally {
        await manager.disconnect(record.host);
      }
    })();
    const endedAt = new Date().toISOString();
    await journal.record({
      ...record,
      status: 'killed',
      stopReason: 'killed',
      remoteKilled: true,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      endedAt,
    });
    const redactor = new Redactor(loaded.config.app.redactionPatterns);
    await new AuditLog(loaded.config.audit, redactor).append({
      ts: endedAt,
      taskId: `run:${record.id}`,
      host: record.host,
      command: `kill run ${record.id}`,
      risk: 'modifying',
      approvalSource: 'user',
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      userPrompt: `opsh runs kill ${record.id}`,
      cwd: process.cwd(),
    });
    process.stdout.write(`opsh: killed run ${id} on ${record.host}.\n`);
    return;
  }
  fail('opsh: usage: opsh runs [list|show <id>|kill <id> --yes]');
}

/**
 * Open an interactive PTY on a host. This is operator-initiated only: it is
 * never exposed as an agent tool, so it cannot bypass risk classification.
 */
export async function cmdAttach(args: string[]): Promise<void> {
  const hostName = args[0];
  if (!hostName) fail('opsh: usage: opsh attach <host> [command]');
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail('opsh: attach needs an interactive terminal.');
  }
  const command = args.slice(1).join(' ').trim() || undefined;

  const loaded = await loadConfig();
  const file = await loadHostsFile();
  const projectHosts = await loadProjectHosts();
  const hostConfigs = mergeHosts(file.hosts, projectHosts);
  if (!hostConfigs.some((host) => host.name === hostName)) {
    fail(`opsh: unknown host "${hostName}". Run "opsh hosts list".`);
  }
  const [{ ConnectionManager }, { AuditLog }, { Redactor }] = await Promise.all([
    import('./ssh/manager.js'),
    import('./safety/audit.js'),
    import('./safety/redaction.js'),
  ]);
  const manager = new ConnectionManager({
    hosts: hostConfigs,
    app: loaded.config.app,
    ssh: loaded.config.ssh,
    prompts: {
      password: async (name: string): Promise<string> => {
        throw new Error(`opsh: ${name} needs an SSH password; run opsh interactively instead.`);
      },
      passphrase: async (name: string, keyPath: string): Promise<string> => {
        throw new Error(`opsh: ${keyPath} needs a passphrase for ${name}; run opsh interactively instead.`);
      },
    },
  });

  const stdin = process.stdin as NodeJS.ReadStream & {
    setRawMode?: (mode: boolean) => void;
    isRaw?: boolean;
  };
  const startedAt = Date.now();
  let stream: RemoteTerminal | undefined;
  let raw = false;
  let detachStdin: ((data: Buffer) => void) | undefined;
  let detachResize: (() => void) | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const wasRaw = stdin.isRaw ?? false;

  try {
    await manager.connect(hostName);
    const connection = manager.connection(hostName);
    if (!connection) throw new Error(`opsh: ${hostName} did not stay connected.`);
    stream = await connection.openTerminal(
      {
        term: process.env.TERM ?? 'xterm-256color',
        cols: process.stdout.columns ?? 80,
        rows: process.stdout.rows ?? 24,
        ...(command ? { command } : {}),
      },
      {
        onData: (chunk) => process.stdout.write(chunk),
        onClose: () => resolveClosed(),
        onError: (error) => {
          process.stderr.write(`\nopsh: ${error.message}\n`);
          resolveClosed();
        },
      },
    );
    const terminal = stream;
    detachStdin = (data: Buffer): void => {
      // Ctrl-] detaches locally instead of being sent to the remote PTY.
      if (data.includes(0x1d)) {
        terminal.close();
        return;
      }
      terminal.write(data.toString('utf8'));
    };
    detachResize = (): void =>
      terminal.resize(process.stdout.columns ?? 80, process.stdout.rows ?? 24);
    stdin.setRawMode?.(true);
    raw = true;
    stdin.resume();
    stdin.on('data', detachStdin);
    process.stdout.on('resize', detachResize);
    process.stderr.write(`\r\nopsh: attached to ${hostName} · Ctrl-] to detach\r\n`);
    await closed;
  } catch (error) {
    process.stderr.write(`opsh: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    if (detachStdin) stdin.off('data', detachStdin);
    if (detachResize) process.stdout.off('resize', detachResize);
    if (raw) stdin.setRawMode?.(wasRaw);
    stdin.pause();
    await new AuditLog(loaded.config.audit, new Redactor(loaded.config.app.redactionPatterns)).append({
      ts: new Date().toISOString(),
      taskId: `attach:${hostName}`,
      host: hostName,
      command: command ? `attach ${command}` : 'attach',
      risk: 'modifying',
      approvalSource: 'user',
      exitCode: null,
      durationMs: Date.now() - startedAt,
      timedOut: false,
      userPrompt: `opsh attach ${hostName}`,
      cwd: process.cwd(),
    });
    await manager.shutdown();
  }
}

function headlessEventPrinter(json: boolean): (event: AgentEvent) => void {
  if (json) return (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  return (event) => {
    switch (event.type) {
      case 'assistant-text':
        if (event.text) process.stdout.write(event.text);
        return;
      case 'tool-event': {
        const tool = event.event;
        if (tool.type === 'tool-start') {
          process.stdout.write(`\n$ ${tool.summary}\n`);
        } else if (tool.type === 'host-data') {
          process.stdout.write(tool.chunk);
        } else if (tool.type === 'host-complete') {
          const result = tool.result;
          const status = result.skipped
            ? `skipped${result.skipReason ? `: ${result.skipReason}` : ''}`
            : result.timedOut
              ? 'timeout'
              : result.exitCode === 0
                ? 'ok'
                : `exit ${result.exitCode ?? '?'}`;
          process.stdout.write(`\n[${result.host}] ${status} (${result.durationMs}ms)\n`);
        } else if (tool.type === 'blocked') {
          process.stderr.write(`\nblocked ${tool.name}: ${tool.reason}\n`);
        }
        return;
      }
      case 'error':
        process.stderr.write(`\n${event.message}\n`);
        return;
      case 'notice':
        process.stderr.write(`${event.message}\n`);
        return;
      case 'task-end':
        if (event.task.summary) process.stdout.write(`\n${event.task.summary}\n`);
        return;
      default:
        return;
    }
  };
}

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

  const [{ createServices }, { HeadlessApprover, runHeadless }] = await Promise.all([
    import('./agent/host.js'),
    import('./agent/headless.js'),
  ]);
  const approver = new HeadlessApprover({
    allowModifying: flags.has('allow-modifying'),
    allowDestructive: flags.has('allow-destructive'),
    allowPlan: flags.has('allow-plan'),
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

export async function cmdConfig(args: string[]): Promise<void> {
  if (args[0] === 'init') {
    await ensureInitialConfigFiles();
    process.stdout.write(`opsh: initialized\n  config: ${configDir()}/config.yaml\n  hosts:  ${hostsPath()}\n  rules:  ${rulesDir()}/\n  audit:  ${auditPath()}\n`);
    return;
  }
  if (args[0] === 'validate') {
    await loadCredentials();
    await loadModelCatalog();
    const loaded = await loadConfig();
    await loadHostsFile();
    await loadProjectHosts();
    const state = await loadState();
    const active = pickInitialModel(loaded.config.llm, state.activeModel);
    process.stdout.write(
      `opsh: configuration valid\n  config: ${loaded.configFile}\n${loaded.projectFile ? `  project: ${loaded.projectFile}\n` : ''}  models: ${availableModels(loaded.config.llm).length}\n  active: ${modelDisplay(active)}\n  hosts: ${hostsPath()}\n  rules: ${rulesDir()}\n`,
    );
    for (const warning of loaded.warnings) process.stdout.write(`  warning: ${warning}\n`);
    return;
  }
  fail('opsh: usage: opsh config <init|validate>');
}
