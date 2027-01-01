import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { externalHost, LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

/** What only a separate machine can show. `npm run test:hosts` provides one. */
describe.skipIf(!externalHost)('disposable SSH host', () => {
  let manager: ConnectionManager;

  beforeAll(async () => {
    const host = await LocalSshd.create();
    manager = new ConnectionManager({
      hosts: [host.hostConfig('host', { platform: 'linux' })],
      app: testAppConfig(),
      ssh: testSshConfig(host.knownHostsFile),
      prompts: noPrompts,
    });
    await manager.connect('host');
  });
  afterAll(() => manager?.shutdown());

  const sh = async (command: string): Promise<string> =>
    (await manager.exec('host', command, { timeoutMs: 10_000 })).stdout;

  it('is detected as Linux', async () => {
    expect(await manager.probePlatform('host', 10_000)).toBe('linux');
  });

  it('runs as the login user and uses real root only with sudo', async () => {
    expect(await sh('id -un')).toBe('free\n');
    const root = await manager.exec('host', 'id -u', { timeoutMs: 10_000, sudo: {} });
    expect(root).toMatchObject({ exitCode: 0, stdout: '0\n' });
  });

  it('kills a timed-out command and its children', async () => {
    const pids = `/tmp/opsh-pids-${Date.now()}`;
    const result = await manager.exec('host', `sleep 300 & echo $! $$ >${pids}; wait`, { timeoutMs: 1_500 });
    expect(result).toMatchObject({ timedOut: true, remoteKilled: true });
    expect((await sh(`cat ${pids}`)).trim().split(' ')).toHaveLength(2);
    expect(await sh(`for p in $(cat ${pids}); do [ -d /proc/$p ] && ! grep -q '^State:.Z' /proc/$p/status && echo $p; done; rm -f ${pids}`)).toBe('');
  });
});
