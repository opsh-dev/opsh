import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/loader.js';
import { configPath } from '../../../src/util/paths.js';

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
