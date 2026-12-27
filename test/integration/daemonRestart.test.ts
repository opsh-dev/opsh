import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonClient, clientIdentity } from '../../src/client/client.js';
import { OPSH_VERSION } from '../../src/config/defaults.js';
import { readRegistration } from '../../src/protocol/registration.js';
import { PROTOCOL_VERSION, type RunInfo } from '../../src/protocol/types.js';
import { auditPath, configPath } from '../../src/util/paths.js';
import { isProcessAlive } from '../../src/util/process.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
// Absolute, because a background daemon starts in the home directory.
const loader = ['--import', new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href];

let home: string;
let env: NodeJS.ProcessEnv;
let old: ChildProcess;
let client: DaemonClient | undefined;

interface Cli {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

function run(script: string, args: string[] = []): Cli {
  const child = spawn(process.execPath, [...loader, path.join(root, script), ...args], {
    cwd: home,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output, exited: new Promise((resolve) => child.once('exit', resolve)) };
}

const opsh = (...args: string[]): Cli => run('src/cli.ts', args);

async function startRun(): Promise<RunInfo> {
  client = await DaemonClient.connect((await readRegistration())!, clientIdentity('tui'));
  return client.request('run.start', {
    kind: 'prompt',
    prompt: 'write the file',
    cwd: home,
    workspaceRoot: home,
    targetExpression: '',
    targetHosts: [],
    mode: 'build',
    approvals: { kind: 'interactive' },
  });
}

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-restart-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  vi.stubEnv('XDG_DATA_HOME', path.join(home, '.local', 'share'));
  vi.stubEnv('XDG_CACHE_HOME', path.join(home, '.cache'));
  env = { ...process.env };
  await fs.mkdir(path.dirname(configPath()), { recursive: true });
  await fs.writeFile(
    configPath(),
    [
      'llm:',
      '  active: mock',
      '  models:',
      '    - id: mock',
      '      provider: anthropic',
      '      model: mock-model',
      'audit:',
      `  path: ${auditPath()}`,
    ].join('\n'),
  );
  const daemon = run('test/integration/fixtures/oldDaemon.ts');
  old = daemon.child;
  await vi.waitFor(() => expect(daemon.output()).toContain('ready'), { timeout: 20_000 });
});

afterEach(async () => {
  client?.close();
  client = undefined;
  const registration = await readRegistration();
  for (const pid of new Set([registration?.pid, old.pid])) {
    if (pid === undefined || !isProcessAlive(pid)) continue;
    process.kill(pid, 'SIGTERM');
    await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), { timeout: 15_000 });
  }
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

// Signals and file modes differ on Windows, where the daemon tests do not run.
describe.skipIf(process.platform === 'win32')('restarting a daemon of an older release', () => {
  it('replaces an idle daemon with this release', async () => {
    const restart = opsh('daemon', 'restart');
    expect(await restart.exited, restart.output()).toBe(0);
    expect(restart.output()).toContain(`stopped (pid ${old.pid}, opsh 0.0.1)`);
    expect(await readRegistration()).toMatchObject({ protocol: PROTOCOL_VERSION, version: OPSH_VERSION });
    expect((await readRegistration())!.pid).not.toBe(old.pid);
  });

  it('refuses while a run is active, waits for it with --wait, and never cancels it', async () => {
    const started = await startRun();
    const refused = opsh('daemon', 'restart');
    expect(await refused.exited).toBe(1);
    expect(refused.output()).toContain('nothing was stopped');
    expect(refused.output()).toContain(started.id);

    const waiting = opsh('daemon', 'restart', '--wait');
    await vi.waitFor(() => expect(waiting.output()).toContain(started.id), { timeout: 15_000 });
    waiting.child.kill('SIGINT');
    expect(await waiting.exited).toBe(130);
    expect(waiting.output()).toContain('keeps running');
    const [run] = await client!.request('run.list', { active: true });
    expect(run).toMatchObject({ id: started.id, status: 'running' });

    const restart = opsh('daemon', 'restart', '--wait');
    await vi.waitFor(() => expect(restart.output()).toContain(started.id), { timeout: 15_000 });
    expect(isProcessAlive(old.pid!)).toBe(true);
    await client!.request('run.cancel', { runId: started.id });
    expect(await restart.exited, restart.output()).toBe(0);
    expect(await readRegistration()).toMatchObject({ version: OPSH_VERSION });
  });

  it('stops through the daemon itself with --force', async () => {
    await startRun();
    const stop = opsh('daemon', 'stop', '--force');
    expect(await stop.exited, stop.output()).toBe(0);
    const log = await fs.readFile(path.join(home, '.local/share/opsh/daemon/daemon.log'), 'utf8');
    expect(log).toContain('daemon stopping: requested by a client');
    expect(await readRegistration()).toBeUndefined();
  });
});
