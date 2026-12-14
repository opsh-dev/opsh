#!/usr/bin/env node
import process from 'node:process';
import { OPSH_VERSION } from './config/defaults.js';
import { configDir, auditPath, sessionsDir } from './util/paths.js';
import { isMusl } from './util/platform.js';
import { enableCodeCache, fail, lazyNativeBindings, saveCodeCacheWhenIdle } from './startup.js';

const HELP = `opsh ${OPSH_VERSION} — Operator Shell

Usage:
  opsh                         start the TUI (opens the most recent session)
  opsh --continue              resume the most recent session
  opsh --session <id>          resume a specific session
  opsh --no-daemon             run tasks in a private server that stops with the TUI
  opsh sessions list           list saved sessions
  opsh sessions export <id>    print a saved session as JSON
  opsh sessions remove <id>    delete a saved session
  opsh runs list               list recorded command runs
  opsh runs show <id>          print one run record as JSON
  opsh runs kill <id> --yes    kill an orphaned run on its host
  opsh exec --target <expr> [options] "<prompt>"
                               run one agent task without the TUI
  opsh daemon start|stop|status
                               manage the background daemon that keeps runs going
  opsh daemon list [--all]     list daemon runs
  opsh daemon follow <run-id>  replay and stream a run; answer its approvals
  opsh daemon cancel <run-id>  cancel a daemon run
  opsh runbook list            list saved runbooks
  opsh runbook show <id>       print one runbook
  opsh runbook validate [id] [--json]
                               check runbook files without running them
  opsh runbook run <id> --target <expr> [options]   run a saved procedure
  opsh attach <host> [command] open an interactive terminal on a host
  opsh hosts import [--update] import concrete hosts from ~/.ssh/config
  opsh hosts list              list configured hosts and status
  opsh hosts add [options]     add or replace a host in hosts.yaml
  opsh hosts detect <name>     probe a host for its platform and default shell
  [--write]                    persist the detected platform in hosts.yaml
  opsh hosts remove <name>     remove a host
  opsh models list             list configured AI models and active selection
  opsh models use <id>         persist the selected model id (configured or preset)
  opsh models remove <id>      remove a model from llm.models in config.yaml
  opsh audit tail [--follow] [--json]   show the append-only audit log
  opsh audit verify [--json]            verify the audit hash chain
  opsh config init             create config, hosts, and default rule files
  opsh config validate         validate config and print paths
  opsh upgrade [--check]       update opsh to the latest release
  opsh uninstall [--purge]     remove opsh from this machine
  opsh --help | --version

hosts add options:
  --name <name> --address <host> --user <user> [--port 22]
  [--tags web,prod] [--group eu-west] [--key ~/.ssh/id_ed25519]
  [--password | --keyboard-interactive | --agent] [--proxy-jump bastion]
  [--platform auto|linux|darwin|freebsd|windows|esxi|ios|junos|generic]
  [--shell sh|bash|powershell|cmd|vendor]
  [--allow-command "show version,show ip interface brief"]

exec options:
  --target <expr>        hosts to act on (required)
  --mode plan|build      approval mode (defaults to approval.profile)
  --model <id>           model to use (defaults to the active model)
  --session <id>         carry a saved session's context
  --allow-modifying      approve modifying commands and file writes
  --allow-destructive    approve destructive commands
  --allow-plan           approve plans and multi-host target sets
  --allow-sensitive-read  approve reads of keys, credentials, and secrets
  --json                 print agent events as JSON lines
  --detach               start the run in the daemon, print its id, and exit
  --daemon | --no-daemon run in the shared daemon (starting it), or in a private
                         server for this command; by default a running daemon is used

runbook run options:
  --target <expr>        hosts to act on (required)
  --set name=value       set a runbook variable (repeatable)
  --mode plan|build      approval mode (defaults to approval.profile)
  --dry-run              print resolved steps and risks without executing
  --allow-modifying      approve modifying commands
  --allow-destructive    approve destructive commands
  --allow-plan           approve multi-host target sets
  --allow-sensitive-read  approve reads of keys, credentials, and secrets
  --json                 print events as JSON lines
  --daemon | --no-daemon as for exec

Config: ${configDir()}/config.yaml, hosts.yaml, rules/
Audit:  ${auditPath()}
Sessions: ${sessionsDir()}
`;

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

async function startTui(options: { resume?: string; daemon?: boolean } = {}): Promise<void> {
  // Bun builds embed their own runtime and use OpenTUI's Bun FFI backend, so the
  // Node version gate only applies to the Node build.
  const isBun = typeof (process.versions as Record<string, string | undefined>).bun === 'string';
  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  if (!isBun && (nodeMajor < 26 || (nodeMajor === 26 && nodeMinor < 4))) {
    fail('opsh: the TUI requires Node.js 26.4 or newer (OpenTUI uses Node FFI).');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail('opsh: the TUI requires an interactive terminal. Try "opsh --help" for non-interactive commands.');
  }
  suppressFfiExperimentalWarning();
  // React picks its build when it is first imported. The development build
  // re-renders several times slower, so it must be requested explicitly.
  process.env.NODE_ENV ??= 'production';
  // OpenTUI loads a glibc native library unless OPENTUI_LIBC says otherwise.
  // The musl build bundles the musl variant, so select it on Alpine-style
  // systems before OpenTUI is imported.
  if (isMusl()) process.env.OPENTUI_LIBC ||= 'musl';
  const restoreBindings = await lazyNativeBindings();
  const [{ createCliRenderer }, React, { createRoot }, { App }, { AppController }, { installResizeFastPath }] =
    await Promise.all([
      import('@opentui/core'),
      import('react'),
      import('@opentui/react'),
      import('./ui/App.js'),
      import('./ui/AppController.js'),
      import('./ui/resize.js'),
    ]);
  restoreBindings();
  const controller = new AppController();
  try {
    const { tuiServers } = await import('./cli/taskServer.js');
    await controller.init({ ...options, servers: tuiServers });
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
      // Full-screen UI like vim/htop. The alternate screen has no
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
  saveCodeCacheWhenIdle();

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
  enableCodeCache();
  const raw = process.argv.slice(2);
  // `--no-daemon` belongs to the TUI launch forms: none, --continue, --session <id>.
  const stripped = raw.filter((arg) => arg !== '--no-daemon');
  const tuiLaunch = stripped.length === 0 || stripped[0] === '--continue' || stripped[0] === '--session';
  const noDaemon = stripped.length !== raw.length && tuiLaunch;
  const args = noDaemon ? stripped : raw;
  const tui = noDaemon ? { daemon: false } : {};
  if (args.length === 0) {
    await startTui(tui);
    return;
  }
  const [command, ...rest] = args;
  if (command === '--continue') {
    await startTui({ ...tui, resume: 'latest' });
    return;
  }
  if (command === '--session') {
    const id = rest[0];
    if (!id) fail('opsh: --session requires a session id. Run "opsh sessions list".');
    await startTui({ ...tui, resume: id });
    return;
  }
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
          await (await import('./cli/commands/hosts.js')).cmdHostsImport(rest.slice(1));
          return;
        case 'add':
          await (await import('./cli/commands/hosts.js')).cmdHostsAdd(rest.slice(1));
          return;
        case 'detect':
          await (await import('./cli/commands/hosts.js')).cmdHostsDetect(rest.slice(1));
          return;
        case 'remove':
        case 'rm':
          await (await import('./cli/commands/hosts.js')).cmdHostsRemove(rest.slice(1));
          return;
        case 'list':
        case undefined:
          await (await import('./cli/commands/hosts.js')).cmdHostsList();
          return;
        default:
          fail(`opsh: unknown hosts subcommand "${rest[0]}". See "opsh --help".`);
      }
      break;
    case 'models':
      await (await import('./cli/commands/models.js')).cmdModels(rest);
      return;
    case 'audit':
      await (await import('./cli/commands/audit.js')).cmdAudit(rest);
      return;
    case 'config':
      await (await import('./cli/commands/config.js')).cmdConfig(rest);
      return;
    case 'upgrade':
      await (await import('./cli/commands/upgrade.js')).cmdUpgrade(rest);
      return;
    case 'uninstall':
      await (await import('./cli/commands/uninstall.js')).cmdUninstall(rest);
      return;
    case 'sessions':
      await (await import('./cli/commands/sessions.js')).cmdSessions(rest);
      return;
    case 'runs':
      await (await import('./cli/commands/runs.js')).cmdRuns(rest);
      return;
    case 'exec':
      await (await import('./cli/commands/exec.js')).cmdExec(rest);
      return;
    case 'runbook':
      await (await import('./cli/commands/runbook.js')).cmdRunbook(rest);
      return;
    case 'attach':
      await (await import('./cli/commands/attach.js')).cmdAttach(rest);
      return;
    case 'daemon':
      await (await import('./cli/commands/daemon.js')).cmdDaemon(rest);
      return;
    default:
      fail(`opsh: unknown command "${command}". See "opsh --help".`);
  }
}

main().catch((error) => {
  fail(`opsh: ${(error as Error).message}`);
});
