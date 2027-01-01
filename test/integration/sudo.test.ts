import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../src/config/defaults.js';
import type { ApprovalRequest, AuditEntry, ExecOptions, ExecResult } from '../../src/core/types.js';
import { Workspace } from '../../src/core/workspace.js';
import { ApprovalManager } from '../../src/safety/approval.js';
import { Redactor } from '../../src/safety/redaction.js';
import { RiskClassifier } from '../../src/safety/risk.js';
import { InMemorySudo } from '../../src/safety/sudo.js';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { ToolExecutor, type ToolContext, type ToolResult } from '../../src/tools/executor.js';
import { killRecordedRun } from '../../src/tools/runs/kill.js';
import { targetRuntime } from '../support/targets.js';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

/**
 * Sudo over a real SSH server. By default a stand-in `sudo` on the server's
 * PATH applies sudo's password rules but keeps the login user. To check against
 * a real sudo, set OPSH_TEST_HOST_PORT, OPSH_TEST_KEY, and
 * OPSH_TEST_KNOWN_HOSTS, or run `npm run test:hosts`, for a disposable host with two users: `free`
 * (passwordless) and `pass` (password `secret-pw`).
 */
const realPort = process.env.OPSH_TEST_HOST_PORT;
const available = realPort !== undefined || (existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen'));

const FAKE_SUDO = `#!/bin/sh
state=$(dirname "$0")
echo "$*" | cut -c1-20 >>"$state/calls"
noninteractive= prompt=
while :; do case "$1" in
  -n) noninteractive=1; shift;;
  -k|-S) shift;;
  -p) prompt=$2; shift 2;;
  *) break;;
esac; done
if [ -e "$state/password" ]; then
  if [ -n "$noninteractive" ]; then echo "sudo: a password is required" >&2; exit 1; fi
  tries=0
  while :; do
    printf %s "$prompt" >&2
    if ! IFS= read -r given; then echo "sudo: $tries incorrect password attempt" >&2; exit 1; fi
    [ "$given" = "$(cat "$state/password")" ] && break
    tries=$((tries + 1)); echo "Sorry, try again." >&2
  done
fi
exec "$@"
`;

describe.skipIf(!available)('sudo over SSH', () => {
  let manager: ConnectionManager;
  let bin: string;
  let root: string;
  let answers: string[];
  let prompts: number;
  let approve: boolean;
  let beforeApproval: () => Promise<void>;
  let requests: ApprovalRequest[];
  let audits: AuditEntry[];
  let executor: ToolExecutor;

  const HOST = 'free';
  const PASSWORD_HOST = 'pass';

  /** Run a shell command as root, outside the tools under test. */
  const sh = async (command: string): Promise<string> => {
    const result = await manager.exec(HOST, command, { timeoutMs: 10_000, sudo: {} });
    if (result.exitCode !== 0) throw new Error(result.stderr);
    return result.stdout;
  };

  beforeAll(async () => {
    bin = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-sudo-'));
    if (!realPort) {
      for (const name of [HOST, PASSWORD_HOST]) {
        await fs.mkdir(path.join(bin, name));
        await fs.writeFile(path.join(bin, name, 'sudo'), FAKE_SUDO, { mode: 0o755 });
      }
      await fs.writeFile(path.join(bin, PASSWORD_HOST, 'password'), 'secret-pw');
    }
    const servers = realPort
      ? []
      : await Promise.all(
          [HOST, PASSWORD_HOST].map((name) => LocalSshd.create({ path: `${path.join(bin, name)}:/usr/bin:/bin` })),
        );
    const known = path.join(bin, 'known_hosts');
    await fs.writeFile(
      known,
      realPort ? await fs.readFile(process.env.OPSH_TEST_KNOWN_HOSTS!) : servers.map((item) => item.knownHostsLine()).join(''),
    );
    const hosts = [HOST, PASSWORD_HOST].map((name, index) =>
      realPort
        ? {
            name,
            address: '127.0.0.1',
            port: Number(realPort),
            user: name,
            auth: { type: 'key' as const, keyPath: process.env.OPSH_TEST_KEY! },
            tags: [],
            platform: 'linux' as const,
          }
        : servers[index]!.hostConfig(name, { platform: 'linux' }),
    );
    manager = new ConnectionManager({ hosts, app: testAppConfig(), ssh: testSshConfig(known), prompts: noPrompts });
    await Promise.all(hosts.map((host) => manager.connect(host.name)));
    stop = async () => {
      await manager.shutdown();
      await Promise.all(servers.map((server) => server.stop()));
      await fs.rm(bin, { recursive: true, force: true });
    };
  });
  let stop: () => Promise<void> = async () => undefined;
  afterAll(() => stop());

  beforeEach(async () => {
    root = (await sh('mktemp -d')).trim();
    answers = [];
    prompts = 0;
    approve = true;
    beforeApproval = async () => undefined;
    requests = [];
    audits = [];
    executor = build('build');
  });

  function build(profile: 'plan' | 'build'): ToolExecutor {
    const redactor = new Redactor();
    return new ToolExecutor({
      sessions: manager,
      classifier: new RiskClassifier(DEFAULT_RISK_RULES),
      approvals: new ApprovalManager({
        config: { profile },
        redactor,
        approver: {
          requestApproval: async (request) => {
            requests.push(request);
            await beforeApproval();
            return { approved: approve, source: 'user' };
          },
        },
      }),
      audit: { append: async (entry: AuditEntry) => void audits.push(entry) } as never,
      redactor,
      sudo: new InMemorySudo(
        async () => {
          prompts++;
          return answers.shift() ?? 'secret-pw';
        },
        (host, signal) => manager.hasPasswordlessSudo(host, signal),
      ),
      config: { concurrency: 2, maxOutputBytes: 1 << 20, commandTimeoutMs: 10_000, failFast: false },
      targets: targetRuntime(manager.hosts),
    });
  }

  const context = (): ToolContext => ({
    taskId: 'task-sudo',
    prompt: 'sudo',
    targetExpression: 'manual',
    targetHosts: [HOST, PASSWORD_HOST],
    targetSet: new Set([HOST, PASSWORD_HOST]),
    signal: new AbortController().signal,
  });
  const write = (input: Record<string, unknown>, hosts = [HOST]): Promise<ToolResult> =>
    executor.writeFile({ scope: 'remote', hosts, sudo: true, path: `${root}/app.conf`, ...input }, context());
  const edit = (input: Record<string, unknown>, hosts = [HOST]): Promise<ToolResult> =>
    executor.editFile({ scope: 'remote', hosts, sudo: true, path: `${root}/app.conf`, ...input }, context());
  const failure = (result: ToolResult): string => {
    expect(result.ok).toBe(false);
    return [result.summary, ...result.results.map((entry) => entry.error ?? entry.skippedReason ?? '')].join('\n');
  };
  const run = (hosts: string[], command: string): Promise<ToolResult> =>
    executor.runCommand({ scope: 'remote', hosts, command, sudo: true }, context());

  const until = async (check: () => Promise<boolean>): Promise<void> => {
    for (let attempt = 0; attempt < 50 && !(await check()); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  it.each([HOST, PASSWORD_HOST])('kills a sudo command and its children on %s', async (host) => {
    const sudo = host === HOST ? {} : { password: 'secret-pw' };
    const pids = `${root}/pids`;
    const command = `sleep 300 & echo $! $$ >${pids}; wait`;
    const alive = async (): Promise<string> =>
      sh(`for p in $(cat ${pids}); do [ -d /proc/$p ] && ! grep -q '^State:.Z' /proc/$p/status && echo $p; done; rm -f ${pids}`);
    const timedOut = await manager.exec(host, command, { timeoutMs: 1_500, sudo });
    expect(timedOut).toMatchObject({ timedOut: true, remoteKilled: true });
    expect(await alive()).toBe('');

    const abort = new AbortController();
    const handle = await manager.startExec(host, command, { timeoutMs: 60_000, sudo, signal: abort.signal });
    await until(async () => (await sh(`cat ${pids} 2>/dev/null || :`)) !== '');
    abort.abort();
    expect(await handle.result).toMatchObject({ stopReason: 'cancelled', remoteKilled: true });
    expect(await alive()).toBe('');
  });

  it.skipIf(realPort !== undefined)('says so when a sudo command could not be killed', async () => {
    const password = path.join(bin, PASSWORD_HOST, 'password');
    const handle = await manager.startExec(PASSWORD_HOST, 'exec sleep 300', {
      timeoutMs: 60_000,
      sudo: { password: 'secret-pw' },
    });
    await until(async () => handle.pid !== undefined);
    try {
      await fs.writeFile(password, 'rotated');
      handle.stop('cancelled');
      const result = await handle.result;
      expect(result.remoteKilled).toBe(false);
      expect(result.stderr).toContain('may still be running on the host');
    } finally {
      await fs.writeFile(password, 'secret-pw');
      process.kill(-handle.pid!, 'SIGKILL');
    }
  });

  it('kills a recorded sudo run, but never a process that reused its pid', async () => {
    const handle = await manager.startExec(HOST, 'sleep 300', { timeoutMs: 60_000, sudo: {} });
    await until(async () => handle.pid !== undefined);
    const record = {
      id: 'run_test',
      taskId: 'task',
      host: HOST,
      command: 'sleep 300',
      risk: 'modifying' as const,
      timeoutMs: 60_000,
      sudo: true as const,
      platform: 'linux' as const,
      ownerPid: 1,
      startedAt: new Date().toISOString(),
      status: 'interrupted' as const,
      pid: handle.pid!,
    };
    const exec = (command: string, options: ExecOptions): Promise<ExecResult> => manager.exec(HOST, command, options);
    const sudo = new InMemorySudo(async () => '', async () => true);
    const old = { ...record, startedAt: new Date(Date.now() - 3_600_000).toISOString() };
    expect(await killRecordedRun(exec, old, sudo)).toEqual({ status: 'reused' });
    if (realPort) {
      const { sudo: _sudo, ...unprivileged } = record;
      expect(await killRecordedRun(exec, unprivileged, sudo)).toMatchObject({ status: 'survived' });
    }
    expect(await killRecordedRun(exec, record, sudo)).toMatchObject({ status: 'killed' });
    await handle.result;
    expect(await killRecordedRun(exec, record, sudo)).toEqual({ status: 'gone' });
  });

  it('asks for a password only on the host that needs one, and never passes it to the command', async () => {
    const result = await run([HOST, PASSWORD_HOST], 'cat; echo done');
    expect(result).toMatchObject({ ok: true });
    expect(result.results.map((entry) => entry.stdout)).toEqual(['done\n', 'done\n']);
    expect(prompts).toBe(1);
  });

  it('asks again after a wrong password', async () => {
    answers = ['wrong'];
    expect((await run([PASSWORD_HOST], 'echo done')).ok).toBe(false);
    expect((await run([PASSWORD_HOST], 'echo done')).ok).toBe(true);
    expect(prompts).toBe(2);
    executor = build('build');
    answers = ['wrong'];
    expect(failure(await write({ content: 'x' }, [PASSWORD_HOST]))).toMatch(/: 1 incorrect password attempt/);
    expect(requests.filter((request) => request.kind === 'write-file')).toHaveLength(0);
    expect((await write({ content: 'x' }, [PASSWORD_HOST])).ok).toBe(true);
  });

  it.each([HOST, PASSWORD_HOST])('creates and edits a file on %s, keeping metadata and a backup', async (host) => {
    expect((await write({ content: 'port = 80\nname = é\n', mode: 0o640 }, [host])).ok).toBe(true);
    await sh(`chmod 2640 ${root}/app.conf`);
    const before = await sh(`stat -c '%a %u %g' ${root}/app.conf`);
    expect((await edit({ old_text: '80', new_text: '8080' }, [host])).ok).toBe(true);
    expect(await sh(`cat ${root}/app.conf`)).toBe('port = 8080\nname = é\n');
    expect(await sh(`cat ${root}/app.conf.opsh.bak`)).toBe('port = 80\nname = é\n');
    expect(await sh(`stat -c '%a %u %g' ${root}/app.conf`)).toBe(before);
    expect(await sh(`stat -c '%a %u %g' ${root}/app.conf.opsh.bak`)).toBe(before);
    expect((await sh(`ls -A ${root}`)).trim().split('\n')).toEqual(['app.conf', 'app.conf.opsh.bak']);
    expect(requests.at(-1)).toMatchObject({ title: `Write with sudo to ${root}/app.conf on ${host}?` });
    expect(requests.at(-1)?.diff).toContain('+port = 8080');
    expect(audits.at(-1)).toMatchObject({ decision: 'allow', capabilities: ['write', 'priv.escalate'] });
    expect(audits.at(-1)?.command).toContain(', sudo)');
  });

  it('writes a large file, quotes odd paths, and applies a new mode', async () => {
    const odd = `${root}/it's $(id) \`x\` -n.conf`;
    const content = `${'é'.repeat(100)}\n`.repeat(5_000);
    expect((await write({ path: odd, content })).ok).toBe(true);
    const quoted = `'${odd.replace(/'/g, `'\\''`)}'`;
    expect(Number(await sh(`wc -c < ${quoted}`))).toBe(Buffer.byteLength(content));
    expect((await write({ path: odd, content: '', mode: 0o600 })).ok).toBe(true);
    expect((await sh(`stat -c '%a %s' ${quoted}`)).trim()).toBe('600 0');
  });

  it('refuses a file that changed while the operator decided', async () => {
    await sh(`echo one > ${root}/app.conf`);
    beforeApproval = async () => void (await sh(`echo two > ${root}/app.conf`));
    expect(failure(await edit({ old_text: 'one', new_text: '1' }))).toContain('changed on free during approval');
    beforeApproval = async () => void (await sh(`chmod 600 ${root}/app.conf`));
    expect(failure(await edit({ old_text: 'two', new_text: '2' }))).toContain('changed on free during approval');
    beforeApproval = async () => void (await sh(`echo mine > ${root}/new.conf`));
    expect(failure(await write({ path: `${root}/new.conf`, content: 'x' }))).toContain('during approval');
    expect(await sh(`cat ${root}/app.conf ${root}/new.conf`)).toBe('two\nmine\n');
    expect((await sh(`ls -A ${root}`)).trim().split('\n')).toEqual(['app.conf', 'new.conf']);
  });

  it('refuses links, directories, binary content, and a linked backup', async () => {
    await sh(`cd ${root} && echo real > real && ln -s real link && mkdir dir && printf '\\377\\n' > latin`);
    expect(failure(await write({ path: `${root}/link`, content: 'x' }))).toContain('symbolic link');
    expect(failure(await write({ path: `${root}/dir`, content: 'x' }))).toContain('not a regular file');
    expect(failure(await write({ path: `${root}/latin`, content: 'x' }))).toContain('not UTF-8');
    expect(requests).toHaveLength(0);
    await sh(`ln -s /etc/hosts ${root}/real.opsh.bak`);
    expect(failure(await write({ path: `${root}/real`, content: 'x' }))).toContain('non-regular backup');
    expect(await sh(`cat ${root}/real`)).toBe('real\n');
  });

  it('changes nothing when denied, and does not use root in plan mode', async () => {
    await sh(`echo one > ${root}/app.conf`);
    approve = false;
    failure(await edit({ old_text: 'one', new_text: '1' }));
    executor = build('plan');
    failure(await edit({ old_text: 'one', new_text: '1' }, [PASSWORD_HOST]));
    expect(prompts).toBe(0);
    expect(requests).toHaveLength(1);
    expect(audits.map((entry) => entry.decision)).toEqual(['deny', 'deny']);
    expect(await sh(`cat ${root}/app.conf`)).toBe('one\n');
  });

  describe('transfers', () => {
    const binary = Buffer.from([0, 255, 254, 1, 0xc3, 0x28, 10, 13, 10]);
    let local: string;

    beforeEach(async () => {
      local = await fs.mkdtemp(path.join(bin, 'workspace-'));
      await fs.writeFile(path.join(local, 'app.bin'), binary);
      await sh(`chmod 700 ${root}`);
    });

    const transfer = (tool: 'uploadFile' | 'downloadFile', input: Record<string, unknown>, hosts = [HOST]): Promise<ToolResult> =>
      executor[tool](
        { hosts, sudo: true, local_path: 'app.bin', remote_path: `${root}/app.bin`, ...input },
        { ...context(), workspace: new Workspace(local) },
      );

    it.each([HOST, PASSWORD_HOST])('copies binary content both ways on %s, and keeps mode and owner', async (host) => {
      if (host === PASSWORD_HOST) answers = ['wrong'];
      if (host === PASSWORD_HOST) expect(failure(await transfer('uploadFile', {}, [host]))).toContain('incorrect password');
      expect((await transfer('uploadFile', {}, [host])).ok).toBe(true);
      expect(await sh(`stat -c %a ${root}/app.bin`)).toBe('644\n');
      await sh(`chmod ${realPort ? '2750' : '750'} ${root}/app.bin; ${realPort ? `chown 12:34 ${root}/app.bin` : ':'}`);
      const before = await sh(`stat -c '%a %u %g' ${root}/app.bin`);

      await fs.writeFile(path.join(local, 'app.bin'), 'second');
      const second = await transfer('uploadFile', {}, [host]);
      expect(second.results[0]).toMatchObject({ status: 'ok', stdout: expect.stringContaining(`backup ${root}/app.bin.opsh.bak`) });
      expect(await sh(`stat -c '%a %u %g' ${root}/app.bin; cat ${root}/app.bin`)).toBe(`${before}second`);
      expect((await sh(`ls -A ${root}`)).trim().split('\n')).toEqual(['app.bin', 'app.bin.opsh.bak']);

      const down = await transfer('downloadFile', { remote_path: `${root}/app.bin.opsh.bak`, local_path: 'back.bin' }, [host]);
      expect(down.ok).toBe(true);
      expect(await fs.readFile(path.join(local, 'back.bin'))).toEqual(binary);
      expect((await fs.stat(path.join(local, 'back.bin'))).mode & 0o777).toBe(0o600);
      expect(audits.at(-1)).toMatchObject({ action: 'download', exitCode: 0, command: expect.stringContaining('(sudo)') });
      expect(requests.at(-1)!.title).toContain('with sudo');
    });

    it('copies a directory both ways', async () => {
      await fs.mkdir(path.join(local, 'site/sub'), { recursive: true });
      await fs.writeFile(path.join(local, 'site/index.html'), 'one');
      await fs.writeFile(path.join(local, 'site/sub/run'), binary, { mode: 0o755 });
      await fs.symlink('/etc/hostname', path.join(local, 'site/link'));
      const up = () => transfer('uploadFile', { local_path: 'site', remote_path: `${root}/www/` });
      expect((await up()).ok).toBe(true);
      expect(await sh(`cd ${root}/www; stat -c '%a %n' index.html sub sub/run; ls`)).toBe(
        '644 index.html\n755 sub\n755 sub/run\nindex.html\nsub\n',
      );
      expect(requests[0]!.title).toBe('Upload with sudo directory site?');
      expect(requests[0]!.detail).toContain('Replaces: 0 existing files\nSkipped: 1 links');
      expect((await up()).ok).toBe(true);
      expect(requests[1]!.detail).toContain('replace: sub/run (9 B)');

      const down = await transfer('downloadFile', { local_path: 'copy', remote_path: `${root}/www` });
      expect(down.results[0]?.stdout).toContain('Downloaded 2 files');
      expect(await fs.readFile(path.join(local, 'copy/sub/run'))).toEqual(binary);
      expect((await fs.stat(path.join(local, 'copy/sub/run'))).mode & 0o777).toBe(0o700);
      expect((await fs.stat(path.join(local, 'copy/index.html'))).mode & 0o777).toBe(0o600);
    });

    it('does not follow a link that could point at any file of the host', async () => {
      await sh(`ln -s /etc/hostname ${root}/link`);
      expect(failure(await transfer('downloadFile', { remote_path: `${root}/link`, local_path: 'x' }))).toContain('symbolic link');
      expect(failure(await transfer('uploadFile', { remote_path: `${root}/link` }))).toContain('symbolic link');
      expect(requests).toHaveLength(1);
    });

    it('does not use root in plan mode or before an upload is approved', async () => {
      executor = build('plan');
      failure(await transfer('uploadFile', {}, [PASSWORD_HOST]));
      failure(await transfer('downloadFile', { local_path: 'x' }, [PASSWORD_HOST]));
      executor = build('build');
      approve = false;
      failure(await transfer('uploadFile', {}, [PASSWORD_HOST]));
      expect(prompts).toBe(0);
      expect(await sh(`ls -A ${root}`)).toBe('');
    });
  });

  it('refuses a relative path, the workspace, and hosts without sudo', async () => {
    expect(failure(await write({ path: 'app.conf', content: 'x' }))).toContain('absolute');
    const local = await executor.writeFile(
      { scope: 'local', path: '/app.conf', content: 'x', sudo: true },
      { ...context(), workspace: new Workspace(bin) },
    );
    expect(failure(local)).toContain('only supported for remote hosts');
    const other = targetRuntime([{ ...manager.hosts[0]!, platform: 'windows' }]);
    Object.assign(executor.options, { targets: other });
    expect(failure(await write({ content: 'x' }))).toContain('sudo is not supported');
  });
});
