#!/usr/bin/env node
import process from 'node:process';
import { OPSH_VERSION } from './config/defaults.js';
import { ensureInitialConfigFiles, loadConfig, loadHostsFile, loadProjectHosts, mergeHosts, saveHostsFile } from './config/loader.js';
import { importSshConfig } from './config/sshConfig.js';
import { configDir, hostsPath, rulesDir, auditPath, statePath } from './config/paths.js';
import { loadState, saveState } from './config/state.js';
import { availableModels, findAnyModel, modelApiKeyEnv, modelDisplay, modelKeySource, pickInitialModel } from './llm/registry.js';
import { loadCredentials } from './llm/credentials.js';
import { loadModelCatalog } from './llm/catalogSource.js';
import { removeModelFromConfig } from './config/modelConfig.js';
import { resolveModel } from './llm/presets.js';
import { tailAuditFile } from './safety/audit.js';
import { installResizeFastPath } from './ui/resize.js';
import type { AuthMethod, HostConfig } from './config/types.js';

const HELP = `opsh ${OPSH_VERSION} — Operator Shell

Usage:
  opsh                         start the interactive TUI
  opsh hosts import [--update] import concrete hosts from ~/.ssh/config
  opsh hosts list              list configured hosts and status
  opsh hosts add [options]     add or replace a host in hosts.yaml
  opsh hosts remove <name>     remove a host
  opsh models list             list configured AI models and active selection
  opsh models use <id>         persist the selected model id (configured or preset)
  opsh models remove <id>      remove a model from llm.models in config.yaml
  opsh audit tail [--follow] [--json]   show the append-only audit log
  opsh config init             create config, hosts, and default rule files
  opsh config validate         validate config and print paths
  opsh --help | --version

hosts add options:
  --name <name> --address <host> --user <user> [--port 22]
  [--tags web,prod] [--group eu-west] [--key ~/.ssh/id_ed25519]
  [--password | --keyboard-interactive | --agent] [--proxy-jump bastion]

Config: ${configDir()}/config.yaml, hosts.yaml, rules/
Audit:  ${auditPath()}
`;

function fail(message: string): never {
  process.stderr.write(`${message.startsWith('opsh:') ? message : `opsh: ${message}`}\n`);
  process.exit(1);
}

async function cmdHostsImport(args: string[]): Promise<void> {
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

async function cmdHostsAdd(args: string[]): Promise<void> {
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

async function cmdHostsRemove(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const name = args[0];
  if (!name) fail('opsh: usage: opsh hosts remove <name>');
  const file = await loadHostsFile();
  const next = file.hosts.filter((host) => host.name !== name);
  if (next.length === file.hosts.length) fail(`opsh: no host named "${name}" in ${hostsPath()}`);
  await saveHostsFile(next, file.groups ?? []);
  process.stdout.write(`opsh: removed host ${name}\n`);
}

async function cmdHostsList(): Promise<void> {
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

async function cmdModels(args: string[]): Promise<void> {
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

async function cmdAudit(args: string[]): Promise<void> {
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

async function cmdConfig(args: string[]): Promise<void> {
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

/**
 * Node prints an ExperimentalWarning the first time OpenTUI loads `node:ffi`.
 * It is expected and not actionable, so keep the TUI output clean while
 * forwarding every other warning.
 */
function suppressFfiExperimentalWarning(): void {
  const emit = process.emitWarning.bind(process) as (...args: unknown[]) => void;
  process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
    if (
      typeof warning === 'string' &&
      warning.startsWith('FFI is an experimental feature') &&
      args[0] === 'ExperimentalWarning'
    ) {
      return;
    }
    emit(warning, ...args);
  }) as typeof process.emitWarning;
}

async function startTui(): Promise<void> {
  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  if (nodeMajor < 26 || (nodeMajor === 26 && nodeMinor < 4)) {
    fail('opsh: the TUI requires Node.js 26.4 or newer (OpenTUI uses Node FFI).');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail('opsh: the TUI requires an interactive terminal. Try "opsh --help" for non-interactive commands.');
  }
  suppressFfiExperimentalWarning();
  const [{ createCliRenderer }, React, { createRoot }, { App }, { AppController }] =
    await Promise.all([
      import('@opentui/core'),
      import('react'),
      import('@opentui/react'),
      import('./ui/App.js'),
      import('./ui/AppController.js'),
    ]);
  const controller = new AppController();
  try {
    await controller.init();
  } catch (error) {
    fail(`opsh: ${(error as Error).message}`);
  }

  let renderer;
  try {
    renderer = await createCliRenderer({
      stdin: process.stdin,
      stdout: process.stdout,
      useMouse: true,
      targetFps: 60,
      maxFps: 60,
      // OpenTUI coalesces SIGWINCH itself. Width-only drags keep the current
      // frame; installResizeFastPath below flushes height changes.
      debounceDelay: 100,
      autoFocus: false,
      exitOnCtrlC: false,
      // Ctrl+J is the portable newline binding. Kitty-aware terminals also let
      // the TUI distinguish Shift+Enter from Enter.
      useKittyKeyboard: {},
      // Full-screen UI like vim/htop/opencode. The alternate screen has no
      // terminal scrollback, so the wheel cannot reveal the shell behind opsh;
      // transcript scrolling is handled inside the app instead.
      screenMode: 'alternate-screen',
      clearOnShutdown: true,
    });
  } catch (error) {
    fail(`opsh: could not start the terminal renderer: ${(error as Error).message}`);
  }

  if (controller.terminalTitleEnabled()) {
    renderer.setTerminalTitle('opsh');
  }

  // Keep OpenTUI's 100 ms debounce for width-only changes, but apply height
  // changes immediately so shrinking does not hide the prompt and growing
  // does not leave an empty strip while the debounce expires.
  const stopResizeFastPath = installResizeFastPath(renderer);

  const root = createRoot(renderer);
  const exited = new Promise<void>((resolve) => {
    root.render(React.createElement(App, { controller, onExit: resolve }));
  });

  try {
    await exited;
  } finally {
    stopResizeFastPath();
    if (controller.terminalTitleEnabled()) {
      try {
        renderer.setTerminalTitle('');
      } catch {
        // Title support is best-effort.
      }
    }
    renderer.destroy();
    await renderer.closed.catch(() => {});
    await controller.shutdown();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    await startTui();
    return;
  }
  const [command, ...rest] = args;
  switch (command) {
    case '--help':
    case '-h':
    case 'help':
      process.stdout.write(HELP);
      return;
    case '--version':
    case '-v':
    case 'version':
      process.stdout.write(`opsh ${OPSH_VERSION}\n`);
      return;
    case 'hosts':
      switch (rest[0]) {
        case 'import':
          await cmdHostsImport(rest.slice(1));
          return;
        case 'add':
          await cmdHostsAdd(rest.slice(1));
          return;
        case 'remove':
        case 'rm':
          await cmdHostsRemove(rest.slice(1));
          return;
        case 'list':
        case undefined:
          await cmdHostsList();
          return;
        default:
          fail(`opsh: unknown hosts subcommand "${rest[0]}". See "opsh --help".`);
      }
      break;
    case 'models':
      await cmdModels(rest);
      return;
    case 'audit':
      await cmdAudit(rest);
      return;
    case 'config':
      await cmdConfig(rest);
      return;
    default:
      fail(`opsh: unknown command "${command}". See "opsh --help".`);
  }
}

main().catch((error) => {
  fail(`opsh: ${(error as Error).message}`);
});
