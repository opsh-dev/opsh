import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionStore } from '../../../src/agent/session.js';
import { saveHostsFile } from '../../../src/config/loader.js';
import { DaemonClient, DaemonRequestError, clientIdentity } from '../../../src/client/client.js';
import { API_VERSION, OpshClient } from '../../../src/client/public.js';
import { requestStop, requestStopWhenIdle } from '../../../src/client/lifecycle.js';
import { RunStream } from '../../../src/client/runStream.js';
import { resetModelCatalogSourceForTests } from '../../../src/llm/catalogSource.js';
import { resetCredentialCacheForTests } from '../../../src/llm/credentials.js';
import type { LLMProvider } from '../../../src/llm/types.js';
import { OPSH_VERSION } from '../../../src/config/defaults.js';
import { readRegistration, registrationPath, writeRegistration } from '../../../src/protocol/registration.js';
import { findOutdatedDaemon } from '../../../src/update/daemon.js';
import { basicAuth } from '../../../src/protocol/auth.js';
import { probeDaemon } from '../../../src/protocol/health.js';
import { requestHttp } from '../../../src/protocol/transport.js';
import type {
  AttachResult,
  ClientKind,
  EventEnvelope,
  Interaction,
  RunInfo,
  RunRequest,
} from '../../../src/protocol/types.js';
import { startDaemon, type RunningDaemon } from '../../../src/server/daemon.js';
import { auditPath, configPath, hostsPath, mcpPath } from '../../../src/util/paths.js';
import { fileURLToPath } from 'node:url';
import { runExec } from '../../../src/cli/commands/execRun.js';
import { connectTaskServer, startPrivateServer, type TaskServer } from '../../../src/cli/taskServer.js';
import { AppController } from '../../../src/ui/AppController.js';
import { exitCodeFor } from '../../../src/cli/daemonRun.js';
import { cmdDaemon } from '../../../src/cli/commands/daemon.js';
import { DaemonController } from '../../../src/ui/remote/daemonController.js';
import type { HostConnections } from '../../../src/ui/remote/types.js';
import type { ApprovalRequest } from '../../../src/core/types.js';
import { MockLLMProvider, textResponse, toolResponse, type MockResponder } from '../../support/mockProvider.js';
import { host } from '../../support/fixtures.js';

let home: string;
let workspace: string;
let daemon: RunningDaemon | undefined;
const clients: DaemonClient[] = [];
let responder: MockResponder;

async function writeConfig(extra = ''): Promise<void> {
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
      // DEFAULT_CONFIG resolves the audit path at import, before HOME is
      // stubbed; pin it inside the temporary home.
      'audit:',
      '  enabled: true',
      `  path: ${auditPath()}`,
      extra,
    ].join('\n'),
  );
}

async function start(settings: Record<string, number> = {}): Promise<RunningDaemon> {
  daemon = await startDaemon({
    providerFactory: (): LLMProvider => new MockLLMProvider((request, index) => responder(request, index)),
    settings: { idleTimeoutMinutes: 0, ...settings },
  });
  return daemon;
}

async function connect(kind: ClientKind = 'tui'): Promise<DaemonClient> {
  const registration = await readRegistration();
  if (!registration) throw new Error('no registration');
  const client = await DaemonClient.connect(registration, clientIdentity(kind));
  clients.push(client);
  return client;
}

function promptRequest(patch: Partial<RunRequest> = {}): RunRequest {
  return {
    kind: 'prompt',
    prompt: 'write the file',
    cwd: workspace,
    workspaceRoot: workspace,
    targetExpression: '',
    targetHosts: [],
    mode: 'build',
    approvals: { kind: 'interactive' },
    ...patch,
  } as RunRequest;
}

/** A model that writes out.txt in the workspace, then finishes. */
function writesFile(): MockResponder {
  return (_request, index) =>
    index === 0
      ? toolResponse('write_file', { scope: 'local', path: 'out.txt', content: 'hello\n' }, 'call-1')
      : textResponse('done');
}

interface Followed {
  events: EventEnvelope[];
  interactions: Interaction[];
  resolved: string[];
  ended: Promise<RunInfo>;
  stream: RunStream;
  attached: Promise<AttachResult | undefined>;
}

function follow(client: DaemonClient, runId: string, autoAttach = true): Followed {
  const events: EventEnvelope[] = [];
  const interactions: Interaction[] = [];
  const resolved: string[] = [];
  let finish!: (run: RunInfo) => void;
  const ended = new Promise<RunInfo>((resolve) => {
    finish = resolve;
  });
  const stream = new RunStream(client, runId, {
    event: (envelope) => events.push(envelope),
    end: (run) => finish(run),
    interaction: (interaction) => interactions.push(interaction),
    resolved: (id) => resolved.push(id),
  });
  const attached = autoAttach ? stream.attach() : Promise.resolve(undefined);
  return { events, interactions, resolved, ended, stream, attached };
}

async function until<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function untilAsync<T>(read: () => Promise<T | undefined>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function auditRecords(): Promise<Array<Record<string, unknown>>> {
  try {
    const text = await fs.readFile(auditPath(), 'utf8');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-daemon-')));
  workspace = path.join(home, 'work');
  await fs.mkdir(workspace, { recursive: true });
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  vi.stubEnv('XDG_DATA_HOME', path.join(home, '.local', 'share'));
  vi.stubEnv('XDG_CACHE_HOME', path.join(home, '.cache'));
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  resetModelCatalogSourceForTests();
  resetCredentialCacheForTests();
  responder = writesFile();
  await writeConfig();
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await daemon?.stop('test');
  daemon = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(home, { recursive: true, force: true });
});

describe('daemon lifecycle', () => {
  it('registers a private HTTP endpoint and removes it on stop', async () => {
    const running = await start();
    const registration = await readRegistration();
    expect(registration?.pid).toBe(process.pid);
    expect(registration?.password.length).toBeGreaterThanOrEqual(32);
    expect(new URL(registration!.url).hostname).toBe('127.0.0.1');
    if (process.platform !== 'win32') {
      expect((await fs.stat(registrationPath())).mode & 0o777).toBe(0o600);
      expect((await fs.stat(path.dirname(registrationPath()))).mode & 0o700).toBe(0o700);
    }
    const client = await connect('cli');
    const info = await client.request('daemon.info', {});
    expect(info).toMatchObject({ pid: process.pid, clients: 0, runs: [] });

    await running.stop('test');
    daemon = undefined;
    expect(await readRegistration()).toBeUndefined();
    await expect(probeDaemon(running.registration, 200)).resolves.toBeUndefined();
  });

  it('refuses a second daemon for the same data directory', async () => {
    await start();
    await expect(startDaemon({ settings: { idleTimeoutMinutes: 0 } })).rejects.toThrow(/already running/);
  });

  it('rejects a client with the wrong password', async () => {
    const running = await start();
    await expect(
      DaemonClient.connect({ ...running.registration, password: 'x'.repeat(64) }, clientIdentity('cli')),
    ).rejects.toThrow(/could not reach/);
  });

  it('requires the registration password on every HTTP request', async () => {
    const running = await start();
    const url = `${running.registration.url}/api/info`;
    expect((await requestHttp(url, { method: 'GET', headers: {} })).status).toBe(401);
    expect(
      (await requestHttp(url, {
        method: 'GET',
        headers: { authorization: basicAuth(running.registration.password) },
      })).status,
    ).toBe(200);
  });

  it('refuses finished hosts outside the target, or without a rollout', async () => {
    await saveHostsFile([host('web-01'), host('web-02')]);
    await start();
    const client = await connect('cli');
    const runbook = {
      id: 'deploy',
      name: 'deploy',
      variables: {},
      steps: [{ name: 'a', command: 'id' }],
      path: '/tmp/deploy.yaml',
      source: 'user' as const,
    };
    const run = (completedHosts: string[], rollout?: { batches: number[] }) =>
      client.request('run.start', {
        kind: 'runbook',
        cwd: process.cwd(),
        targetExpression: 'web-01',
        targetHosts: ['web-01'],
        mode: 'build',
        approvals: { kind: 'headless', allowModifying: false, allowDestructive: false, allowPlan: false, allowSensitiveRead: false },
        runbook: { ...runbook, ...(rollout ? { rollout } : {}) },
        variables: {},
        completedHosts,
      });
    await expect(run(['web-02'], { batches: [1] })).rejects.toThrow('completedHosts');
    await expect(run(['web-01'])).rejects.toThrow('completedHosts');
  });

  it('validates request parameters', async () => {
    await start();
    const client = await connect('cli');
    await expect(
      client.request('run.start', { kind: 'prompt' } as unknown as RunRequest),
    ).rejects.toMatchObject({ code: 'bad-request' });
    await expect(client.request('run.cancel', { runId: 'drun_missing' })).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it('stops only with --force while runs are active', async () => {
    await start();
    const client = await connect();
    const run = await client.request('run.start', promptRequest());
    const followed = follow(client, run.id);
    await until(() => followed.interactions[0]);
    await expect(client.request('daemon.stop', {})).rejects.toMatchObject({ code: 'busy' });
    await client.request('daemon.stop', { force: true });
    await daemon!.closed;
    daemon = undefined;
    expect((await followed.ended).status).not.toBe('running');
  });

  it('waits for active runs before stopping an incompatible daemon', async () => {
    const running = await start();
    const registration = { ...running.registration, protocol: 1 };
    const client = await connect();
    const run = await client.request('run.start', promptRequest());
    const followed = follow(client, run.id);
    await until(() => followed.interactions[0]);
    expect(await requestStop(registration, false)).toBe('busy');

    const waits: number[] = [];
    const stopped = requestStopWhenIdle(registration, {
      pollMs: 20,
      onWaiting: (runs) => waits.push(runs.length),
    });
    await until(() => waits[0]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await client.request('run.list', { active: true })).map((entry) => entry.id)).toEqual([run.id]);
    await client.request('interaction.reply', {
      interactionId: followed.interactions[0]!.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    expect(await stopped).toBe('stopping');
    await running.closed;
    daemon = undefined;
    expect((await followed.ended).status).toBe('completed');
    expect(waits.length).toBeLessThanOrEqual(2);
  });

  it('does not treat a refused password as a stopped daemon', async () => {
    const running = await start();
    expect(await requestStop({ ...running.registration, password: 'x'.repeat(43) }, true)).toBe('unanswered');
    expect(await probeDaemon(running.registration)).toBeDefined();
  });

  it('finds a daemon older than an installed release', async () => {
    expect(await findOutdatedDaemon('99.0.0')).toBeUndefined();
    await start();
    expect(await findOutdatedDaemon('99.0.0')).toMatchObject({ pid: process.pid, version: OPSH_VERSION });
    expect(await findOutdatedDaemon(OPSH_VERSION)).toBeUndefined();
  });

  it('warns when the shared daemon runs another release', async () => {
    const running = await start();
    const warn = vi.fn();
    (await connectTaskServer('exec', { use: 'auto', warn })).client.close();
    expect(warn).not.toHaveBeenCalled();
    await writeRegistration({ ...running.registration, version: '0.0.1' });
    const server = await connectTaskServer('exec', { use: 'auto', warn });
    server.client.close();
    expect(server.shared).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('opsh daemon restart --wait'));
  });
});

describe('daemon runs and approvals', () => {
  it('routes an approval to the attached client and audits who answered', async () => {
    await start();
    const client = await connect();
    const run = await client.request('run.start', promptRequest());
    expect(run).toMatchObject({ status: 'running', startedBy: `tui pid ${process.pid}` });
    const followed = follow(client, run.id);

    const interaction = await until(() => followed.interactions[0]);
    expect(interaction).toMatchObject({ kind: 'approval', runId: run.id });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const reply = await client.request('interaction.reply', {
      interactionId: interaction.id,
      // A write never offers a task grant, so asking for one is ignored.
      reply: { kind: 'approval', decision: { approved: true, forTask: true } },
    });
    expect(reply.accepted).toBe(true);

    const ended = await followed.ended;
    expect(ended.status).toBe('completed');
    expect(await fs.readFile(path.join(workspace, 'out.txt'), 'utf8')).toBe('hello\n');
    expect(followed.events.map((envelope) => envelope.seq)).toEqual(
      followed.events.map((_, index) => index + 1),
    );
    const end = followed.events.find((envelope) => envelope.event.type === 'task-end');
    expect(end?.context?.turns.at(-1)?.prompt).toBe('write the file');
    const waits = followed.events.flatMap(({ event }) => (event.type === 'waiting' ? [event] : []));
    expect(waits.map((event) => event.since !== undefined)).toEqual([true, false]);
    expect(waits[1]!.waitedMs).toBeGreaterThanOrEqual(50);
    expect(end?.context?.turns.at(-1)?.waitedMs).toBe(waits[1]!.waitedMs);

    const approval = (await auditRecords()).find((record) => record.action === 'approval');
    expect(approval).toMatchObject({
      decision: 'allow',
      approvalSource: 'user',
      client: `tui pid ${process.pid}`,
      rule: 'daemon.client',
      cwd: workspace,
    });
    expect(approval).not.toHaveProperty('taskGrant');
  });

  it('delivers terminal-safe events and prompts, and keeps the context raw', async () => {
    const hostile = '\x1b]52;c;cGF3bmVk\x07\x1b[2J';
    responder = (_request, index) =>
      index === 0
        ? toolResponse('write_file', { scope: 'local', path: 'out.txt', content: `x${hostile}\n` }, 'call-1')
        : textResponse(`done${hostile}`);
    await start();
    const client = await connect();
    const run = await client.request('run.start', promptRequest());
    const followed = follow(client, run.id);

    const interaction = await until(() => followed.interactions[0]);
    if (interaction.kind !== 'approval') throw new Error('expected an approval');
    expect(interaction.request.diff).toContain('␛]52;c;cGF3bmVk␇␛[2J');
    await client.request('interaction.reply', {
      interactionId: interaction.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    await followed.ended;

    // The approved bytes are written unchanged; only the display is filtered.
    expect(await fs.readFile(path.join(workspace, 'out.txt'), 'utf8')).toBe(`x${hostile}\n`);
    const shown = JSON.stringify(followed.events.map((envelope) => envelope.event));
    expect(shown).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    expect(shown).toContain('done␛]52;c;cGF3bmVk␇␛[2J');
    const end = followed.events.find((envelope) => envelope.event.type === 'task-end');
    expect(JSON.stringify(end?.context)).toContain('\\u001b]52;c;cGF3bmVk');
  });

  it('refuses an answer from a client that is not attached to the run', async () => {
    await start();
    const owner = await connect();
    const outsider = await connect('cli');
    const run = await owner.request('run.start', promptRequest());
    const followed = follow(owner, run.id);
    const interaction = await until(() => followed.interactions[0]);

    const refused = await outsider.request('interaction.reply', {
      interactionId: interaction.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    expect(refused.accepted).toBe(false);

    // Attaching is what grants the right to answer; the first answer wins.
    const watcher = follow(outsider, run.id, false);
    const attached = await watcher.stream.attach();
    expect(attached.interactions.map((item) => item.id)).toEqual([interaction.id]);
    const denied = await outsider.request('interaction.reply', {
      interactionId: interaction.id,
      reply: { kind: 'approval', decision: { approved: false } },
    });
    expect(denied.accepted).toBe(true);
    const late = await owner.request('interaction.reply', {
      interactionId: interaction.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    expect(late.accepted).toBe(false);
    await until(() => (followed.resolved.includes(interaction.id) ? true : undefined));

    expect((await followed.ended).status).toBe('completed');
    await expect(fs.access(path.join(workspace, 'out.txt'))).rejects.toThrow();
  });

  it('denies an approval nobody answers once no client is attached', async () => {
    await start({ approvalTimeoutMinutes: 0.002 });
    const client = await connect();
    const run = await client.request('run.start', promptRequest());
    const followed = follow(client, run.id);
    await until(() => followed.interactions[0]);
    client.close();

    const observer = await connect('cli');
    const deadline = Date.now() + 5_000;
    let status = 'running';
    while (status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      status = (await observer.request('run.list', {})).find((item) => item.id === run.id)?.status ?? 'missing';
    }
    expect(status).toBe('completed');
    await expect(fs.access(path.join(workspace, 'out.txt'))).rejects.toThrow();
    const approval = (await auditRecords()).find((record) => record.action === 'approval');
    expect(approval).toMatchObject({ decision: 'deny', approvalSource: 'policy', rule: 'daemon.unattended-timeout' });
  });

  it('replays a detached run to a new client, which can then approve it', async () => {
    await start();
    const first = await connect();
    const run = await first.request('run.start', promptRequest());
    const original = follow(first, run.id);
    const pending = await until(() => original.interactions[0]);
    await original.stream.detach();

    const second = await connect();
    const resumed = follow(second, run.id, false);
    const attached = await resumed.stream.attach();
    expect(attached.interactions.map((item) => item.id)).toEqual([pending.id]);
    expect(resumed.events[0]?.event.type).toBe('task-start');
    expect(resumed.events.map((envelope) => envelope.seq)).toEqual(
      original.events.map((envelope) => envelope.seq),
    );

    await second.request('interaction.reply', {
      interactionId: pending.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    expect((await resumed.ended).status).toBe('completed');
    expect(await fs.readFile(path.join(workspace, 'out.txt'), 'utf8')).toBe('hello\n');
  });

  it('applies headless consent without asking anyone', async () => {
    await start();
    const client = await connect('exec');
    const run = await client.request(
      'run.start',
      promptRequest({
        approvals: {
          kind: 'headless',
          allowModifying: true,
          allowDestructive: false,
          allowPlan: false,
          allowSensitiveRead: false,
        },
      }),
    );
    const followed = follow(client, run.id);
    expect((await followed.ended).status).toBe('completed');
    expect(followed.interactions).toEqual([]);
    // Local writes are never approved headlessly, as in `opsh exec`.
    await expect(fs.access(path.join(workspace, 'out.txt'))).rejects.toThrow();
  });

  it('refuses a second run in the same session and build mode under a plan profile', async () => {
    await start();
    const client = await connect();
    const sessionId = 'ses_testsession01';
    const run = await client.request('run.start', promptRequest({ sessionId }));
    const followed = follow(client, run.id);
    await expect(client.request('run.start', promptRequest({ sessionId }))).rejects.toMatchObject({
      code: 'busy',
    });
    await client.request('run.cancel', { runId: run.id });
    expect((await followed.ended).status).toBe('cancelled');

    await writeConfig('approval:\n  profile: plan');
    await expect(client.request('run.start', promptRequest())).rejects.toMatchObject({ code: 'denied' });
  });

  it('rejects unknown hosts and models before starting', async () => {
    await start();
    const client = await connect();
    await expect(
      client.request('run.start', promptRequest({ targetHosts: ['nope'], targetExpression: 'nope' })),
    ).rejects.toThrow(/unknown host/);
    await expect(client.request('run.start', promptRequest({ modelId: 'missing-model' }))).rejects.toThrow(
      /unknown model/,
    );
  });
});

describe('daemon session persistence', () => {
  it('writes the session when no TUI is attached, and leaves it to an attached TUI', async () => {
    await start();
    const store = new SessionStore();
    const session = store.create('Ops session');
    await store.save(session);

    const exec = await connect('exec');
    const detached = await exec.request(
      'run.start',
      promptRequest({ sessionId: session.meta.id, persistSession: true }),
    );
    const followed = follow(exec, detached.id);
    const interaction = await until(() => followed.interactions[0]);
    await exec.request('interaction.reply', {
      interactionId: interaction.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    await followed.ended;
    // The daemon's session write lands just after the run ends.
    const stored = await untilAsync(async () => {
      const file = await new SessionStore().load(session.meta.id);
      return file && file.context.turns.length > 0 ? file : undefined;
    });
    expect(stored.context.turns.map((turn) => turn.prompt)).toEqual(['write the file']);
    expect(stored.pendingTurn).toBeUndefined();

    responder = () => textResponse('nothing to do');
    const tui = await connect('tui');
    const owned = await tui.request(
      'run.start',
      promptRequest({ prompt: 'second', sessionId: session.meta.id, persistSession: true }),
    );
    await follow(tui, owned.id).ended;
    const after = await new SessionStore().load(session.meta.id);
    expect(after?.context.turns.map((turn) => turn.prompt)).toEqual(['write the file']);
  });

  it('flushes a detached session write before stopping', async () => {
    const running = await start();
    const store = new SessionStore();
    const session = store.create('Flush session');
    await store.save(session);

    const exec = await connect('exec');
    const detached = await exec.request(
      'run.start',
      promptRequest({ sessionId: session.meta.id, persistSession: true }),
    );
    const followed = follow(exec, detached.id);
    const interaction = await until(() => followed.interactions[0]);
    await exec.request('interaction.reply', {
      interactionId: interaction.id,
      reply: { kind: 'approval', decision: { approved: true } },
    });
    await followed.ended;

    // Stop immediately: the session write is still queued but must not be lost.
    await running.stop('test');
    daemon = undefined;
    const stored = await new SessionStore().load(session.meta.id);
    expect(stored?.context.turns.map((turn) => turn.prompt)).toEqual(['write the file']);
    expect(stored?.pendingTurn).toBeUndefined();
  });
});

describe('public discovery API', () => {
  it('lists host metadata without credentials and resolves target expressions', async () => {
    await saveHostsFile([
      host('web-01', { tags: ['web'], group: 'eu-west', platform: 'linux', shell: 'sh' }),
    ]);
    await start();
    const client = await connect('cli');

    const hosts = await client.request('hosts.list', { cwd: workspace });
    expect(hosts).toEqual([
      {
        name: 'web-01',
        address: '10.0.0.10',
        port: 22,
        user: 'deploy',
        tags: ['web'],
        group: 'eu-west',
        platform: 'linux',
        shell: 'sh',
        status: 'disconnected',
        attempt: 0,
      },
    ]);
    expect(hosts[0]).not.toHaveProperty('auth');

    await expect(
      client.request('target.resolve', { cwd: workspace, expression: 'tag:web' }),
    ).resolves.toEqual({ expression: 'tag:web', hosts: ['web-01'], missingTerms: [] });
    await expect(
      client.request('target.resolve', { cwd: workspace, expression: 'tag:nope' }),
    ).resolves.toEqual({ expression: 'tag:nope', hosts: [], missingTerms: ['tag:nope'] });
  });

  it('lists and reads saved sessions without exposing raw files', async () => {
    const store = new SessionStore();
    const session = store.create('Public session');
    await store.save(session);
    await start();
    const client = await connect('cli');

    const sessions = await client.request('sessions.list', {});
    expect(sessions.map((entry) => entry.id)).toContain(session.meta.id);
    const loaded = await client.request('sessions.get', { sessionId: session.meta.id });
    expect(loaded.meta.id).toBe(session.meta.id);
    expect(loaded.meta.title).toBe('Public session');
    await expect(
      client.request('sessions.get', { sessionId: 'ses_missing' }),
    ).rejects.toMatchObject({ code: 'not-found' });
  });

  it('exposes the public API version separately from the wire protocol', async () => {
    await start();
    const client = await connect('cli');
    const info = await client.request('daemon.info', {});
    expect(info).toMatchObject({ apiVersion: 1, protocol: 5 });
  });
});

describe('public typed client', () => {
  it('discovers the daemon, resolves a target, and follows a run to completion', async () => {
    await saveHostsFile([host('web-01', { tags: ['web'] })]);
    await start();
    const api = await OpshClient.connect();
    expect(api.registration.pid).toBe(process.pid);
    expect(await api.info()).toMatchObject({ apiVersion: API_VERSION, pid: process.pid });

    const hosts = await api.listHosts(workspace);
    expect(hosts.map((entry) => entry.name)).toEqual(['web-01']);
    expect(await api.resolveTarget(workspace, 'tag:web')).toMatchObject({ hosts: ['web-01'] });

    const run = await api.startRun({
      kind: 'prompt',
      prompt: 'write the file',
      cwd: workspace,
      workspaceRoot: workspace,
      targetExpression: '',
      mode: 'build',
      approvals: { kind: 'interactive' },
    });
    expect(run.targetHosts).toEqual([]);

    const events: string[] = [];
    const interactions: string[] = [];
    let ended!: RunInfo;
    const finished = new Promise<void>((resolve) => {
      void api.followRun(run.id, {
        event: (envelope) => events.push(envelope.event.type),
        interaction: (interaction) => {
          interactions.push(interaction.id);
          void api.reply(interaction.id, { kind: 'approval', decision: { approved: true } });
        },
        end: (finalRun) => {
          ended = finalRun;
          resolve();
        },
      });
    });
    await finished;
    expect(ended.status).toBe('completed');
    expect(events[0]).toBe('task-start');
    expect(events).toContain('task-end');
    expect(interactions).toHaveLength(1);
    expect(await fs.readFile(path.join(workspace, 'out.txt'), 'utf8')).toBe('hello\n');
    api.close();
  });

  it('reports MCP server status and tools through the task server', async () => {
    const fixture = fileURLToPath(new URL('../../fixtures/fake-mcp-server.mjs', import.meta.url));
    await fs.mkdir(path.dirname(mcpPath()), { recursive: true });
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  docs:',
        '    transport: stdio',
        `    command: ${JSON.stringify(process.execPath)}`,
        `    args: [${JSON.stringify(fixture)}]`,
        '    readOnlyTools: [echo]',
      ].join('\n'),
    );
    await start();
    const api = await OpshClient.connect();
    const status = await api.mcpStatus(workspace);
    expect(status.servers[0]).toMatchObject({
      name: 'docs',
      source: 'user',
      transport: 'stdio',
      state: 'connected',
      toolCount: 4,
    });
    expect(status.servers[0]?.tools.find((tool) => tool.name === 'echo')?.readOnly).toBe(true);

    const client = await connect('cli');
    const reloaded = await client.request('mcp.status', { cwd: workspace, reconnect: true });
    expect(reloaded.servers[0]?.state).toBe('connected');
    api.close();
  });

  it('rejects a connection when the daemon password is wrong', async () => {
    const running = await start();
    await expect(
      OpshClient.connect({ registration: { ...running.registration, password: 'x'.repeat(64) } }),
    ).rejects.toThrow();
  });
});

describe('daemon errors', () => {
  it('reports request errors with a code', async () => {
    await start();
    const client = await connect('cli');
    const error = await client.request('run.attach', { runId: 'drun_none' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DaemonRequestError);
    expect((error as DaemonRequestError).code).toBe('not-found');
  });
});

describe('TUI daemon controller', () => {
  const localHosts: HostConnections = {
    getHost: () => undefined,
    addHost: () => {},
    replaceHost: () => {},
    removeHost: () => {},
    status: () => 'disconnected',
    error: () => undefined,
    list: () => [],
    connect: async () => {},
    disconnect: async () => {},
    reconnect: async () => {},
  };

  function controller(client: DaemonClient, approvals: ApprovalRequest[], approve = true): DaemonController {
    return new DaemonController(client, {
      cwd: workspace,
      local: localHosts,
      requestApproval: async (request) => {
        approvals.push(request);
        return { approved: approve, source: 'user' };
      },
      requestSecret: async () => 'secret',
      notice: () => {},
      onHostView: () => {},
      onReconnecting: () => {},
      onDisconnect: () => {},
    });
  }

  it('answers approvals through the dialogs and returns the final context', async () => {
    await start();
    const approvals: ApprovalRequest[] = [];
    const ui = controller(await connect(), approvals);
    await ui.initialize();
    const events: string[] = [];
    let context: unknown;
    const ended = await ui.start(
      promptRequest({ sessionId: 'ses_controller001', persistSession: true }),
      {
        event: (event, snapshot) => {
          events.push(event.type);
          if (snapshot) context = snapshot;
        },
        end: () => {},
      },
      new AbortController().signal,
    );
    expect(ended?.status).toBe('completed');
    expect(approvals).toHaveLength(1);
    expect(events[0]).toBe('task-start');
    expect(events).toContain('task-end');
    expect(context).toMatchObject({ turns: [{ prompt: 'write the file' }] });
    expect(ui.activeRunFor('ses_controller001')).toBeUndefined();
    // The attached TUI owns the session file; the daemon left it alone.
    expect(await new SessionStore().load('ses_controller001')).toBeUndefined();
  });

  it("follows a session's run after the TUI reconnects", async () => {
    await start();
    const first = await connect();
    const run = await first.request('run.start', promptRequest({ sessionId: 'ses_controller002', persistSession: true }));
    first.close();

    const approvals: ApprovalRequest[] = [];
    const ui = controller(await connect(), approvals);
    await ui.initialize();
    const running = ui.activeRunFor('ses_controller002');
    expect(running?.id).toBe(run.id);
    const events: string[] = [];
    const ended = await ui.attach(running!, { event: (event) => events.push(event.type), end: () => {} }, new AbortController().signal);
    expect(ended?.status).toBe('completed');
    expect(events[0]).toBe('task-start');
    expect(approvals).toHaveLength(1);
  });

  it('cancels the run when the operator stops it, and denials stay denials', async () => {
    await start();
    const approvals: ApprovalRequest[] = [];
    const ui = controller(await connect(), approvals, false);
    await ui.initialize();
    const ended = await ui.start(promptRequest(), { event: () => {}, end: () => {} }, new AbortController().signal);
    expect(ended?.status).toBe('completed');
    await expect(fs.stat(path.join(workspace, 'out.txt'))).rejects.toThrow();

    // An operator stop while the approval is open cancels the run in the daemon.
    responder = writesFile();
    const stop = new AbortController();
    const waiting = new DaemonController(await connect(), {
      cwd: workspace,
      local: localHosts,
      requestApproval: (_request, signal) =>
        new Promise((resolve) => {
          stop.abort();
          signal.addEventListener('abort', () => resolve({ approved: false, source: 'user' }), { once: true });
        }),
      requestSecret: async () => 'secret',
      notice: () => {},
      onHostView: () => {},
      onReconnecting: () => {},
      onDisconnect: () => {},
    });
    const cancelled = await waiting.start(promptRequest(), { event: () => {}, end: () => {} }, stop.signal);
    expect(cancelled?.status).toBe('cancelled');
    await expect(fs.stat(path.join(workspace, 'out.txt'))).rejects.toThrow();
  });
});

describe('opsh exec through the daemon', () => {
  it('runs a headless task and prints the in-process JSON result line', async () => {
    await fs.writeFile(
      hostsPath(),
      'version: 1\nhosts:\n  - name: web1\n    address: 127.0.0.1\n    user: ops\n    auth:\n      type: agent\n',
    );
    responder = () => textResponse('all good');
    await start();
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'cwd').mockReturnValue(workspace);
    try {
      const client = await connect('exec');
      await runExec({
        task: { kind: 'prompt', prompt: 'check' },
        target: 'web1',
        approvals: { kind: 'headless', allowModifying: false, allowDestructive: false, allowPlan: false, allowSensitiveRead: false },
        json: true,
        detach: false,
      }, async () => ({ client, shared: true, close: async () => client.close() }));
    } finally {
      vi.restoreAllMocks();
    }
    const records = writes
      .flatMap((chunk) => chunk.split('\n').filter(Boolean))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const started = records.find((line) => line.type === 'started');
    const result = records.find((line) => line.type === 'result');
    const events = records.filter((line) => line.type === 'event');
    for (const record of records) {
      expect(record.schemaVersion).toBe(1);
      expect(typeof record.runId).toBe('string');
      expect('sessionId' in record).toBe(true);
      expect(typeof record.seq).toBe('number');
      expect(record).toHaveProperty('data');
    }
    expect(started).toMatchObject({ seq: 0, data: { run: { id: expect.any(String) } } });
    expect(events.every((line) => Number(line.seq) > 0)).toBe(true);
    // No SSH server is reachable here, so the run stops before the model is
    // called, exactly as an in-process `opsh exec` does.
    expect(result).toMatchObject({
      type: 'result',
      data: {
        status: 'cancelled',
        exitReason: 'cancelled',
        exitCode: exitCodeFor('cancelled'),
        summary: expect.stringContaining('disconnected'),
      },
    });
    expect(Number(result?.seq)).toBeGreaterThan(
      Math.max(0, ...events.map((line) => Number(line.seq))),
    );
    expect(process.exitCode).toBe(exitCodeFor('cancelled'));
    process.exitCode = undefined;
  });

  it('keeps the JSON sequence monotonic when the daemon connection drops mid-run', async () => {
    await fs.writeFile(
      hostsPath(),
      'version: 1\nhosts:\n  - name: web1\n    address: 127.0.0.1\n    user: ops\n    auth:\n      type: agent\n',
    );
    responder = () => textResponse('all good');
    await start();
    const client = await connect('exec');
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      const text = String(chunk);
      writes.push(text);
      // Drop the connection right after the first event reaches stdout.
      if (text.includes('"type":"event"')) client.close();
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'cwd').mockReturnValue(workspace);
    try {
      await runExec({
        task: { kind: 'prompt', prompt: 'check' },
        target: 'web1',
        approvals: { kind: 'headless', allowModifying: false, allowDestructive: false, allowPlan: false, allowSensitiveRead: false },
        json: true,
        detach: false,
      }, async () => ({ client, shared: true, close: async () => client.close() }));
    } finally {
      vi.restoreAllMocks();
    }
    const records = writes
      .flatMap((chunk) => chunk.split('\n').filter(Boolean))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const events = records.filter((line) => line.type === 'event');
    const result = records[records.length - 1];
    expect(events.length).toBeGreaterThan(0);
    expect(result).toMatchObject({
      type: 'result',
      data: { status: 'failed', exitCode: 1, error: expect.stringContaining('connection closed') },
    });
    const seqs = records.map((line) => Number(line.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(Number(result?.seq)).toBe(Math.max(...events.map((line) => Number(line.seq))) + 1);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('writes a terminal result record when daemon follow loses its connection', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    responder = async () => {
      await gate;
      return textResponse('all good');
    };
    await start();
    const client = await connect('exec');
    const started = await client.request('run.start', {
      kind: 'prompt',
      prompt: 'check',
      cwd: workspace,
      workspaceRoot: workspace,
      targetExpression: '',
      targetHosts: [],
      mode: 'build',
      approvals: { kind: 'headless', allowModifying: false, allowDestructive: false, allowPlan: false, allowSensitiveRead: false },
    });
    const originalRequest = DaemonClient.prototype.request;
    let followClient: DaemonClient | undefined;
    vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
      this: DaemonClient,
      method: Parameters<DaemonClient['request']>[0],
      params: Parameters<DaemonClient['request']>[1],
    ) {
      followClient = this;
      return originalRequest.call(this, method, params as never);
    } as DaemonClient['request']);
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      const text = String(chunk);
      writes.push(text);
      if (text.includes('"type":"event"')) followClient?.close();
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await cmdDaemon(['follow', started.id, '--json', '--no-input']);
    } finally {
      release();
      vi.restoreAllMocks();
    }
    const records = writes
      .flatMap((chunk) => chunk.split('\n').filter(Boolean))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const events = records.filter((record) => record.type === 'event');
    const result = records[records.length - 1];
    expect(events.length).toBeGreaterThan(0);
    expect(result).toMatchObject({
      schemaVersion: 1,
      runId: started.id,
      type: 'result',
      data: { status: 'failed', exitCode: 1, error: expect.stringContaining('connection') },
    });
    const seqs = records.map((record) => Number(record.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(Number(result?.seq)).toBe(Math.max(...events.map((event) => Number(event.seq))) + 1);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('maps run status to exit codes', () => {
    expect(exitCodeFor('completed')).toBe(0);
    expect(exitCodeFor('failed')).not.toBe(0);
    expect(exitCodeFor('cancelled')).not.toBe(0);
  });

  it('streams the same versioned records from daemon follow --json', async () => {
    responder = () => textResponse('all good');
    await start();
    const client = await connect('exec');
    const started = await client.request('run.start', {
      kind: 'prompt',
      prompt: 'check',
      cwd: workspace,
      workspaceRoot: workspace,
      targetExpression: '',
      targetHosts: [],
      mode: 'build',
      approvals: { kind: 'headless', allowModifying: false, allowDestructive: false, allowPlan: false, allowSensitiveRead: false },
    });
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      await cmdDaemon(['follow', started.id, '--json', '--no-input']);
    } finally {
      vi.restoreAllMocks();
    }
    const records = writes
      .flatMap((chunk) => chunk.split('\n').filter(Boolean))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records.map((record) => record.type)[0]).toBe('started');
    expect(records[records.length - 1]).toMatchObject({
      type: 'result',
      schemaVersion: 1,
      runId: started.id,
      data: { status: 'completed', exitReason: 'completed', exitCode: 0 },
    });
    for (const record of records) {
      expect(record.schemaVersion).toBe(1);
      expect(record.runId).toBe(started.id);
      expect(record).toHaveProperty('sessionId');
      expect(typeof record.seq).toBe('number');
      expect(record).toHaveProperty('data');
    }
    expect(
      records.slice(1, -1).every((record) => record.type === 'event' && Number(record.seq) > 0),
    ).toBe(true);
    process.exitCode = undefined;
  });
});

describe('private task server', () => {
  it('serves one owner on its own port without a registration', async () => {
    await start();
    const shared = await readRegistration();
    const server = await startPrivateServer('tui');
    try {
      expect(server.shared).toBe(false);
      expect(server.client.registration.url).not.toBe(shared?.url);
      expect(new URL(server.client.registration.url).hostname).toBe('127.0.0.1');
      // The shared daemon's registration is untouched; nobody else can find the private one.
      expect(await readRegistration()).toEqual(shared);
      const info = await server.client.request('daemon.info', {});
      expect(info.runs).toEqual([]);
    } finally {
      await server.close();
    }
    await expect(probeDaemon(server.client.registration, 200)).resolves.toBeUndefined();
    expect(await readRegistration()).toEqual(shared);
  });

  it('cancels its runs when its owner closes it, and the owner sees them end', async () => {
    const server = await startDaemon({
      scope: 'private',
      providerFactory: (): LLMProvider => new MockLLMProvider((request, index) => responder(request, index)),
    });
    const client = await DaemonClient.connect(server.registration, clientIdentity('tui'));
    clients.push(client);
    const run = await client.request('run.start', promptRequest());
    const followed = follow(client, run.id);
    await until(() => followed.interactions[0]);
    await server.stop('owner exited');
    expect((await followed.ended).status).toBe('cancelled');
    await expect(fs.stat(path.join(workspace, 'out.txt'))).rejects.toThrow();
    expect(await readRegistration()).toBeUndefined();
  });

});

describe('task server status', () => {
  it('follows the daemon from connected to lost, then falls back to a private server', async () => {
    const running = await start();
    const client = await connect();
    let fallback: TaskServer | undefined;
    const ui = new AppController();
    const seen: Array<string | undefined> = [];
    ui.subscribe(() => {
      const status = ui.getSnapshot().serverStatus;
      if (seen.at(-1) !== status) seen.push(status);
    });
    try {
      await ui.init({
        servers: {
          connect: async () => ({ client, shared: true, close: async () => client.close() }),
          startPrivate: async () => (fallback = await startPrivateServer('tui')),
        },
      });
      expect(ui.getSnapshot().serverStatus).toBe('daemon');
      await running.stop('test');
      await until(() => fallback, 15_000);
      expect(ui.getSnapshot().serverStatus).toBe('lost');
      // Subscribers are notified at most once per frame.
      await until(() => (seen.at(-1) === 'lost' ? true : undefined));
      expect(seen.filter(Boolean)).toEqual(['daemon', 'reconnecting', 'lost']);
    } finally {
      await ui.shutdown();
    }
  }, 20_000);

  it('reports a private server as running without a daemon', async () => {
    const ui = new AppController();
    try {
      await ui.init({
        servers: {
          connect: () => startPrivateServer('tui'),
          startPrivate: () => startPrivateServer('tui'),
        },
      });
      expect(ui.getSnapshot().startupError).toBeUndefined();
      expect(ui.getSnapshot().serverStatus).toBe('private');
    } finally {
      await ui.shutdown();
    }
  });
});
