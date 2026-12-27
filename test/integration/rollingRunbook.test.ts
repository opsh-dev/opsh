import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalSshd } from './fixtures/sshd.js';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const loader = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href;
const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');

describe.skipIf(!sshdAvailable)('rolling runbook from the CLI over real SSH', () => {
  let fixture: LocalSshd;
  let home: string;

  beforeEach(async () => {
    fixture = await LocalSshd.create();
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-rolling-')));
    const config = path.join(home, '.config', 'opsh');
    await fs.mkdir(path.join(config, 'runbooks'), { recursive: true });
    await fs.writeFile(
      path.join(config, 'config.yaml'),
      YAML.stringify({
        ssh: { knownHostsFile: fixture.knownHostsFile },
        audit: { path: path.join(home, 'audit.jsonl') },
      }),
    );
    await fs.writeFile(
      path.join(config, 'hosts.yaml'),
      YAML.stringify({
        hosts: ['web-01', 'web-02', 'web-03'].map((name) => fixture.hostConfig(name, { tags: ['web'], platform: 'linux' })),
      }),
    );
    // Every host is this machine, so the shared log decides: the second verify fails until `fixed` exists.
    await fs.writeFile(
      path.join(config, 'runbooks', 'deploy.yaml'),
      YAML.stringify({
        version: 2,
        variables: { dir: home },
        rollout: { batches: [1] },
        steps: [
          { name: 'Deploy', command: 'echo deployed >> {{dir}}/log' },
          { name: 'Verify', command: 'test "$(wc -l < {{dir}}/log)" -ne 2 || test -e {{dir}}/fixed' },
        ],
      }),
    );
  });

  afterEach(async () => {
    await fixture.stop();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function opsh(...args: string[]): Promise<{ code: number | null; output: string }> {
    const env = { ...process.env, HOME: home };
    for (const name of ['CONFIG', 'DATA', 'CACHE', 'STATE']) delete (env as NodeJS.ProcessEnv)[`XDG_${name}_HOME`];
    const child = spawn(process.execPath, ['--import', loader, cli, ...args], {
      cwd: home,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    return { code, output };
  }
  const deployed = async (): Promise<number> =>
    (await fs.readFile(path.join(home, 'log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;

  it('stops at a failed host and resumes on the hosts that are left', async () => {
    const dry = await opsh('runbook', 'run', 'deploy', '--target', 'tag:web', '--dry-run', '--json');
    expect(JSON.parse(dry.output)).toMatchObject({
      type: 'dry-run',
      rollout: { batches: [['web-01'], ['web-02'], ['web-03']], maxFailures: 0, pause: 0 },
    });

    const refused = await opsh('runbook', 'run', 'deploy', '--target', 'tag:web');
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('step "Deploy" was not allowed to run');
    expect(await deployed()).toBe(0);

    const first = await opsh('runbook', 'run', 'deploy', '--target', 'tag:web', '--allow-modifying');
    expect(first.code).toBe(1);
    expect(first.output).toContain('- Done (1): web-01');
    expect(first.output).toContain('- Failed (1): web-02 at "Verify"');
    expect(first.output).toContain('- Not started (1): web-03');
    expect(await deployed()).toBe(2);

    const taskId = /--resume (task_\w+)/.exec(first.output)![1]!;
    await fs.writeFile(path.join(home, 'fixed'), '');
    const resumed = await opsh('runbook', 'run', 'deploy', '--resume', taskId, '--allow-modifying');
    expect(resumed.output).toContain('completed. 3 of 3 hosts done.');
    expect(resumed.code).toBe(0);
    expect(resumed.output).not.toContain('[web-01]');
    expect(await deployed()).toBe(4);
  }, 90_000);
});
