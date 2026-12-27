#!/usr/bin/env node
import process from 'node:process';
import { OPSH_VERSION } from './config/defaults.js';
import { isMusl } from './util/platform.js';
import { enableCodeCache, fail, lazyNativeBindings, saveCodeCacheWhenIdle } from './startup.js';
import { findCommandSpec, renderHelp } from './cli/spec.js';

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

/** How long shutdown may take once a signal ended the TUI; nobody is left to interrupt it. */
const SIGNAL_SHUTDOWN_MS = 15_000;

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

  // Closing the terminal can send SIGHUP more than once, and OpenTUI stops
  // handling it after the first. Without this, the second one would end the
  // process before its tasks are cancelled and its sessions saved.
  process.on('SIGHUP', () => {});

  const root = createRoot(renderer);
  let quit = false;
  const exited = new Promise<void>((resolve) => {
    // On SIGHUP, SIGTERM, and similar signals OpenTUI only destroys the
    // renderer, so the app itself never asks to exit.
    renderer.once('destroy', () => {
      if (!quit) setTimeout(() => process.exit(1), SIGNAL_SHUTDOWN_MS).unref();
      resolve();
    });
    const onExit = (): void => {
      quit = true;
      resolve();
    };
    root.render(React.createElement(App, { controller, onExit }));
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
      process.stdout.write(renderHelp(OPSH_VERSION));
      return;
    case '--version':
    case '-v':
    case 'version':
      process.stdout.write(`opsh ${OPSH_VERSION}\n`);
      return;
    default: {
      const spec = findCommandSpec(command);
      if (!spec) fail(`opsh: unknown command "${command}". See "opsh --help".`);
      await spec.handler(rest);
    }
  }
}

main().catch((error) => {
  fail(`opsh: ${(error as Error).message}`);
});
