import { describe, expect, it } from 'vitest';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';

const dockerEnabled = process.env.OPSH_TEST_DOCKER === '1';

/**
 * Optional Docker-backed integration checks.
 * Start test/integration/docker/docker-compose.yml, then set:
 *   OPSH_TEST_DOCKER=1 OPSH_TEST_KEY=/path/key OPSH_TEST_KNOWN_HOSTS=/path/known_hosts
 * known_hosts must contain [127.0.0.1]:2222, [127.0.0.1]:2223, and [target]:2222.
 */
describe.skipIf(!dockerEnabled)('Docker OpenSSH fixture', () => {
  const keyPath = process.env.OPSH_TEST_KEY ?? '/tmp/opsh-podman-key';
  const knownHosts = process.env.OPSH_TEST_KNOWN_HOSTS ?? '/tmp/opsh-podman-known';

  it('runs a command over the containerized target', async () => {
    const manager = new ConnectionManager({
      hosts: [
        {
          name: 'docker-target',
          address: '127.0.0.1',
          port: 2222,
          user: 'opsh',
          auth: { type: 'key', keyPath },
          tags: ['docker'],
        },
      ],
      app: testAppConfig(),
      ssh: testSshConfig(knownHosts),
      prompts: noPrompts,
    });
    await manager.connect('docker-target');
    expect(manager.status('docker-target')).toBe('connected');
    const result = await manager.exec('docker-target', 'printf docker-target-ok', { timeoutMs: 5000 });
    expect(result.stdout).toBe('docker-target-ok');
    await manager.shutdown();
  });

  it('jumps through the containerized bastion to the target service', async () => {
    const manager = new ConnectionManager({
      hosts: [
        {
          name: 'docker-jump',
          address: '127.0.0.1',
          port: 2223,
          user: 'opsh',
          auth: { type: 'key', keyPath },
          tags: ['docker'],
        },
        {
          name: 'docker-behind-jump',
          address: 'target',
          port: 2222,
          user: 'opsh',
          auth: { type: 'key', keyPath },
          tags: ['docker'],
          proxyJump: 'docker-jump',
        },
      ],
      app: testAppConfig(),
      ssh: testSshConfig(knownHosts),
      prompts: noPrompts,
    });
    await manager.connect('docker-behind-jump');
    expect(manager.status('docker-behind-jump')).toBe('connected');
    const result = await manager.exec('docker-behind-jump', 'printf docker-jump-ok', { timeoutMs: 5000 });
    expect(result.stdout).toBe('docker-jump-ok');
    await manager.shutdown();
  });
});
