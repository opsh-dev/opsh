import process from 'node:process';
import { ensureInitialConfigFiles, loadConfig, loadHostsFile, loadProjectHosts, mergeHosts, saveHostsFile } from './config/loader.js';
import { importSshConfig } from './config/sshConfig.js';
import { configDir, hostsPath, rulesDir, auditPath, statePath, sessionsDir } from './util/paths.js';
import { loadState, saveState } from './config/state.js';
import { availableModels, findAnyModel, modelApiKeyEnv, modelDisplay, modelKeySource, pickInitialModel } from './llm/registry.js';
import { loadCredentials } from './llm/credentials.js';
import { loadModelCatalog } from './llm/catalogSource.js';
import { removeModelFromConfig } from './config/modelConfig.js';
import { resolveModel } from './llm/presets.js';
import { tailAuditFile } from './safety/audit.js';
import { SessionStore } from './agent/session.js';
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
