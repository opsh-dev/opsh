import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { loadHostsFile, saveHostsFile } from '../../../../src/config/loader.js';
import type { HostConfig } from '../../../../src/config/types.js';
import { tuiServers } from '../../../../src/cli/taskServer.js';
import { AppController } from '../../../../src/ui/AppController.js';
import { hostsPath } from '../../../../src/util/paths.js';

let home: string;
let controller: AppController;

const host = (name: string, patch: Partial<HostConfig> = {}): HostConfig => ({
  name,
  address: `${name}.example.com`,
  port: 22,
  user: 'ops',
  auth: { type: 'agent' },
  tags: [],
  ...patch,
});
const mine = [host('db'), host('web', { proxyCommand: 'nc %h %p', hostKeyAlias: 'web-key' }), host('cache')];

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-project-hosts-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  vi.stubEnv('XDG_DATA_HOME', path.join(home, '.local', 'share'));
  vi.stubEnv('XDG_CACHE_HOME', path.join(home, '.cache'));
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  const project = path.join(home, 'project');
  await fs.mkdir(project);
  await fs.mkdir(path.dirname(hostsPath()), { recursive: true });
  await saveHostsFile(mine);
  await fs.writeFile(
    path.join(project, 'opsh.yaml'),
    JSON.stringify({ hosts: [host('web', { address: 'project.example.com' }), host('extra')] }),
  );
  vi.spyOn(process, 'cwd').mockReturnValue(project);
  controller = new AppController();
  await controller.init({ servers: tuiServers, daemon: false });
});

afterEach(async () => {
  await controller.shutdown();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(home, { recursive: true, force: true });
});

const saved = async (): Promise<HostConfig[]> => (await loadHostsFile()).hosts;
const until = async (check: (hosts: HostConfig[]) => void): Promise<void> => {
  await vi.waitFor(async () => check(await saved()), { timeout: 5_000 });
};

describe('hosts from a project opsh.yaml', () => {
  it('stay out of hosts.yaml and leave the entry they replace unchanged', async () => {
    expect(controller.state.hosts.map((view) => view.host.address)).toEqual([
      'db.example.com',
      'project.example.com',
      'cache.example.com',
      'extra.example.com',
    ]);
    controller.hostsUi.moveHostToGroup('db', 'prod');
    await until((hosts) => expect(hosts).toEqual([{ ...mine[0], group: 'prod' }, mine[1], mine[2]]));

    // Changes to the project host itself last for this session only.
    controller.hostsUi.moveHostToGroup('web', 'prod');
    await controller.hostsUi.deleteHost('web');
    await controller.hostsUi.deleteHost('extra');
    expect((await saved()).find((entry) => entry.name === 'web')).toEqual(mine[1]);
    expect((await saved()).map((entry) => entry.name).sort()).toEqual(['cache', 'db', 'web']);
    expect(parse(await fs.readFile(hostsPath(), 'utf8'))).toMatchObject({ groups: ['prod'] });
  });

  it('cannot be edited in the host form', async () => {
    controller.dialogs.openHostForm('edit', { host: 'web' });
    expect(controller.state.interaction).toBeUndefined();
    expect(JSON.stringify(controller.state)).toContain('defined in the project opsh.yaml');

    controller.dialogs.openHostForm('edit', { host: 'db' });
    expect(controller.state.interaction).toMatchObject({ type: 'host-form', originalName: 'db' });
    expect(await saved()).toEqual(mine);
  });
});
