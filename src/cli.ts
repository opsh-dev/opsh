#!/usr/bin/env node
import process from 'node:process';
import { writeSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { OPSH_VERSION } from './config/defaults.js';
import { ensureInitialConfigFiles, loadConfig, loadHostsFile, loadProjectHosts, mergeHosts, saveHostsFile } from './config/loader.js';
import { importSshConfig } from './config/sshConfig.js';
import { configDir, hostsPath, rulesDir, auditPath, statePath } from './config/paths.js';
import { loadState, saveState } from './config/state.js';
import { availableModels, findModel, modelApiKeyEnv, modelDisplay, pickInitialModel } from './llm/registry.js';
import { resolveModel } from './llm/presets.js';
import { tailAuditFile } from './safety/audit.js';
import { terminalTitleSequence } from './ui/terminalTitle.js';
import { debounceResize } from './ui/debouncedStdout.js';
import type { AuthMethod, HostConfig } from './config/types.js';

const HELP = `opsh ${OPSH_VERSION} — Operator Shell

Usage:
  opsh                         start the interactive TUI
  opsh hosts import [--update] import concrete hosts from ~/.ssh/config
  opsh hosts list              list configured hosts and status
  opsh hosts add [options]     add or replace a host in hosts.yaml
  opsh hosts remove <name>     remove a host
  opsh models list             list configured AI models and active selection
  opsh models use <id>         persist the selected model id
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
  await saveHostsFile(hosts);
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
  await saveHostsFile(file.hosts);
  process.stdout.write(`opsh: ${index >= 0 ? 'updated' : 'added'} host ${name} in ${hostsPath()}\n`);
}

async function cmdHostsRemove(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const name = args[0];
  if (!name) fail('opsh: usage: opsh hosts remove <name>');
  const file = await loadHostsFile();
  const next = file.hosts.filter((host) => host.name !== name);
  if (next.length === file.hosts.length) fail(`opsh: no host named "${name}" in ${hostsPath()}`);
  await saveHostsFile(next);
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
  await ensureInitialConfigFiles();
  const loaded = await loadConfig({ initialize: false });
  const state = await loadState();
  const models = availableModels(loaded.config.llm);
  const active = pickInitialModel(loaded.config.llm, state.activeModel);
  if (args[0] === 'use') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh models use <id>');
    if (!findModel(loaded.config.llm, id)) {
      fail(`opsh: no configured model with id "${id}". Run "opsh models list".`);
    }
    await saveState({ ...state, activeModel: id });
    process.stdout.write(`opsh: active model set to "${id}" (${statePath()})\n`);
    return;
  }
  if (args[0] !== undefined && args[0] !== 'list') {
    fail('opsh: usage: opsh models [list|use <id>]');
  }
  if (models.length === 0) {
    process.stdout.write(
      `opsh: no models configured. Add llm.models entries to ${configDir()}/config.yaml (see README.md).\n`,
    );
    return;
  }
  for (const raw of models) {
    const model = resolveModel(raw, loaded.config.llm);
    const keyEnv = modelApiKeyEnv(model);
    const keyState = keyEnv ? (process.env[keyEnv] ? 'key=set' : `key=MISSING(${keyEnv})`) : 'key=none';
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

async function startTui(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail('opsh: the TUI requires an interactive terminal. Try "opsh --help" for non-interactive commands.');
  }
  const [{ render }, React, { App }, { AppController }, { parseMouseEvents, MOUSE_TRACKING_ON, MOUSE_TRACKING_OFF }] =
    await Promise.all([
      import('ink'),
      import('react'),
      import('./ui/App.js'),
      import('./ui/AppController.js'),
      import('./ui/mouse.js'),
    ]);
  const controller = new AppController();
  try {
    await controller.init();
  } catch (error) {
    fail(`opsh: ${(error as Error).message}`);
  }

  // Ink has no mouse API. Feed it through a pass-through stream while also
  // parsing SGR wheel events, so the mouse wheel scrolls the transcript
  // instead of the terminal's (unavailable) alternate-screen scrollback.
  const input = new PassThrough();
  Object.assign(input, {
    isTTY: true,
    setRawMode: (enabled: boolean) => process.stdin.setRawMode(enabled),
    ref: () => process.stdin.ref(),
    unref: () => process.stdin.unref(),
  });
  const decoder = new StringDecoder('utf8');
  let mouseCarry = '';
  const onStdinData = (chunk: Buffer | string): void => {
    input.write(chunk);
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    const parsed = parseMouseEvents(text, mouseCarry);
    mouseCarry = parsed.carry;
    for (const event of parsed.events) {
      // Parser uses -1 for wheel up; scrollBack grows toward older output.
      if (event.action === 'wheel' && event.wheel !== undefined) {
        controller.scrollTranscript(-event.wheel * 3);
      } else {
        controller.handleMouseEvent(event);
      }
    }
  };
  const onStdinEnd = (): void => {
    input.end();
  };
  process.stdin.on('data', onStdinData);
  process.stdin.on('end', onStdinEnd);

  let titleSet = false;
  if (controller.terminalTitleEnabled()) {
    try {
      // Set a title before Ink's first frame; the App updates it with the
      // active target as soon as the initial state is rendered.
      writeSync(1, terminalTitleSequence('opsh'));
      titleSet = true;
    } catch {
      // Title support is best-effort.
    }
  }

  // Enter the alternate screen, clear it, home the cursor, then let Ink draw.
  // The clear/home is injected by the stdout wrapper around Ink's enter
  // sequence; no extra clear happens after the first frame.
  const output = debounceResize(process.stdout, 100);
  const instance = render(React.createElement(App, { controller }), {
    stdin: input,
    // Coalesce terminal resize events. Ink repaints on every SIGWINCH by
    // default, so dragging a window edge would redraw continuously.
    stdout: output,
    exitOnCtrlC: false,
    // Full-screen UI like vim/htop/opencode. The alternate screen has no
    // terminal scrollback, so the wheel cannot reveal the shell behind opsh;
    // transcript scrolling is handled inside the app instead.
    alternateScreen: true,
    // Full-frame repaints keep the absolute prompt/overlay layout consistent;
    // incremental partial redraws can leave stale cells in some terminals.
    // 60fps roughly halves input latency, and the transcript is virtualized.
    maxFps: 60,
    // Ctrl+J is the portable newline binding. Kitty-aware terminals also let
    // the TUI distinguish Shift+Enter from Enter.
    kittyKeyboard: { mode: 'auto' },
  });
  // Ink's built-in resize handler repaints once with the old React size and
  // then again after useWindowSize updates. Drop it so only the app's size
  // update produces a frame, avoiding a stale intermediate paint.
  setImmediate(() => output.removeFirstResizeListener());
  process.stdout.write(MOUSE_TRACKING_ON);

  const restoreTerminal = (): void => {
    try {
      writeSync(1, MOUSE_TRACKING_OFF);
    } catch {
      // The terminal may already be gone during shutdown.
    }
    if (titleSet) {
      try {
        writeSync(1, terminalTitleSequence(''));
      } catch {
        // Title support is best-effort.
      }
    }
  };
  process.once('exit', restoreTerminal);

  try {
    await instance.waitUntilExit();
  } finally {
    process.off('exit', restoreTerminal);
    process.stdin.off('data', onStdinData);
    process.stdin.off('end', onStdinEnd);
    process.stdin.pause();
    restoreTerminal();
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
