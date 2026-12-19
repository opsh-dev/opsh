import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { CONFIG_FORMAT, HOSTS_FORMAT } from '../../../src/config/defaults.js';
import {
  ensureInitialConfigFiles,
  loadConfig,
  loadHostsFile,
  loadProjectHosts,
  saveHostsFile,
} from '../../../src/config/loader.js';
import { configPath, hostsPath, projectConfigPath } from '../../../src/util/paths.js';

let previousConfigHome: string | undefined;
let root: string;
let cwd: string;

beforeEach(async () => {
  previousConfigHome = process.env.XDG_CONFIG_HOME;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-config-'));
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-config-cwd-'));
  process.env.XDG_CONFIG_HOME = root;
});

afterEach(async () => {
  if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previousConfigHome;
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('agent limits config', () => {
  it('accepts and ignores a legacy maxTokensPerTask value', async () => {
    const file = configPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'llm:\n  maxTokensPerTask: 200000\n', { mode: 0o600 });

    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.llm).not.toHaveProperty('maxTokensPerTask');
  });

  it('accepts and ignores a legacy confirmThreshold value', async () => {
    const file = configPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'app:\n  confirmThreshold: 3\n', { mode: 0o600 });

    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.app).not.toHaveProperty('confirmThreshold');
  });

  it('has no default tool-round cap', async () => {
    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.app.maxToolIterations).toBe(0);
  });

  it('accepts zero as an unlimited tool-round cap', async () => {
    const file = configPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'app:\n  maxToolIterations: 0\n', { mode: 0o600 });

    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.app.maxToolIterations).toBe(0);
  });
});

describe('daemon config', () => {
  async function write(text: string): Promise<void> {
    const file = configPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, { mode: 0o600 });
  }

  it('uses a running daemon by default', async () => {
    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.daemon).toEqual({
      use: 'auto',
      idleTimeoutMinutes: 30,
      approvalTimeoutMinutes: 15,
      retainRunsMinutes: 1440,
    });
  });

  it('merges partial settings', async () => {
    await write('daemon:\n  use: never\n  idleTimeoutMinutes: 0\n');
    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.daemon).toMatchObject({ use: 'never', idleTimeoutMinutes: 0, approvalTimeoutMinutes: 15 });
  });

  it('rejects unknown keys and out-of-range values', async () => {
    await write('daemon:\n  use: always\n');
    await expect(loadConfig({ cwd, initialize: false })).rejects.toThrow(/daemon/);
    await write('daemon:\n  approvalTimeoutMinutes: 0\n');
    await expect(loadConfig({ cwd, initialize: false })).rejects.toThrow(/daemon/);
    await write('daemon:\n  autoApprove: true\n');
    await expect(loadConfig({ cwd, initialize: false })).rejects.toThrow(/daemon/);
  });
});

describe('config format version', () => {
  async function write(file: string, text: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, { mode: 0o600 });
  }

  it('accepts version 1 and an unversioned config', async () => {
    await write(configPath(), 'version: 1\napp:\n  concurrency: 4\n');
    const { config } = await loadConfig({ cwd, initialize: false });
    expect(config.app.concurrency).toBe(4);
    expect(config).not.toHaveProperty('version');
    await write(configPath(), 'app:\n  concurrency: 5\n');
    expect((await loadConfig({ cwd, initialize: false })).config.app.concurrency).toBe(5);
  });

  it('refuses a config written by a newer opsh', async () => {
    await write(configPath(), `version: ${CONFIG_FORMAT.current + 1}\n`);
    await expect(loadConfig({ cwd, initialize: false })).rejects.toThrow(/config version 2, but this opsh reads up to version 1/);
  });

  it('refuses a newer project opsh.yaml', async () => {
    await write(projectConfigPath(cwd), 'version: 2\n');
    await expect(loadConfig({ cwd, initialize: false })).rejects.toThrow(/opsh\.yaml is config version 2/);
    await expect(loadProjectHosts(cwd)).rejects.toThrow(/opsh\.yaml is config version 2/);
  });

  it('writes the current version into new config and hosts files', async () => {
    const previousDataHome = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = path.join(root, 'data');
    try {
      await ensureInitialConfigFiles();
    } finally {
      if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previousDataHome;
    }
    expect(YAML.parse(await fs.readFile(configPath(), 'utf8')).version).toBe(CONFIG_FORMAT.current);
    expect(YAML.parse(await fs.readFile(hostsPath(), 'utf8')).version).toBe(HOSTS_FORMAT.current);
  });
});

describe('hosts file format version', () => {
  it('reads version 1 and unversioned files, and refuses newer ones', async () => {
    await fs.mkdir(path.dirname(hostsPath()), { recursive: true });
    await fs.writeFile(hostsPath(), 'hosts: []\n');
    expect(await loadHostsFile()).toEqual({ version: 1, hosts: [], groups: [] });
    await fs.writeFile(hostsPath(), 'version: 2\nhosts: []\n');
    await expect(loadHostsFile()).rejects.toThrow(/hosts file version 2, but this opsh reads up to version 1/);
  });

  it('saves the current version', async () => {
    await fs.mkdir(path.dirname(hostsPath()), { recursive: true });
    await saveHostsFile([]);
    expect(YAML.parse(await fs.readFile(hostsPath(), 'utf8')).version).toBe(HOSTS_FORMAT.current);
  });
});

describe('audit config', () => {
  it('defaults fsync off and accepts it on', async () => {
    expect((await loadConfig({ cwd, initialize: false })).config.audit.fsync).toBe(false);
    await fs.mkdir(path.dirname(configPath()), { recursive: true });
    await fs.writeFile(configPath(), 'audit:\n  fsync: true\n', { mode: 0o600 });
    expect((await loadConfig({ cwd, initialize: false })).config.audit.fsync).toBe(true);
    await fs.writeFile(configPath(), 'audit:\n  fsync: yes please\n', { mode: 0o600 });
    await expect(loadConfig({ cwd, initialize: false })).rejects.toThrow(/audit\.fsync/);
  });
});
