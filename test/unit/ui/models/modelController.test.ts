import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../../../src/config/defaults.js';
import type { OpshConfig } from '../../../../src/config/types.js';
import { resetModelCatalogForTests, setModelCatalog } from '../../../../src/llm/catalog.js';
import type { LlmModelConfig } from '../../../../src/llm/config.js';
import {
  credentialSource,
  resetCredentialCacheForTests,
  storeCredential,
} from '../../../../src/llm/credentials.js';
import { ModelController } from '../../../../src/ui/models/modelController.js';
import { initialUIState } from '../../../../src/ui/state.js';
import { configPath } from '../../../../src/util/paths.js';

const KEY_ENV = 'OPSH_TEST_PROVIDER_KEY';
const CATALOG_MODEL: LlmModelConfig = {
  id: 'acme-large',
  provider: 'openai-compatible',
  model: 'large',
  apiKeyEnv: KEY_ENV,
};
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-model-controller-'));
  vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
  vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'config'));
  vi.stubEnv(KEY_ENV, undefined);
  resetCredentialCacheForTests();
  setModelCatalog([
    { id: 'acme', name: 'Acme', description: '', apiKeyEnv: KEY_ENV, models: [CATALOG_MODEL] },
  ]);
});

afterEach(async () => {
  resetModelCatalogForTests();
  resetCredentialCacheForTests();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

function setup(options: { taskRunning?: boolean; secret?: string; active?: LlmModelConfig } = {}) {
  const config: OpshConfig = structuredClone(DEFAULT_CONFIG);
  config.llm.models = [{ id: 'local', provider: 'openai-compatible', model: 'qwen' }];
  let active = options.active;
  const notice = vi.fn();
  const error = vi.fn();
  const selectModel = vi.fn(async (id: string) => {
    if (id === CATALOG_MODEL.id) active = CATALOG_MODEL;
  });
  const controller = new ModelController({
    getState: () => ({ ...initialUIState(), taskRunning: options.taskRunning ?? false }),
    notice,
    error,
    config: () => config,
    activeModel: () => active,
    selectModel,
    requestSecret: async () => {
      if (options.secret === undefined) throw new Error('cancelled');
      return options.secret;
    },
  });
  return { config, controller, notice, error, selectModel };
}

describe('ModelController', () => {
  it('stores a missing provider key before selecting a catalog model', async () => {
    const { controller, selectModel } = setup({ secret: 'secret' });
    expect(await controller.selectCatalogModel('acme', 'acme-large')).toBe(true);
    expect(credentialSource(KEY_ENV)).toBe('stored');
    expect(selectModel).toHaveBeenCalledWith('acme-large');
  });

  it('does not select a catalog model when the key prompt is cancelled', async () => {
    const { controller, selectModel } = setup();
    expect(await controller.selectCatalogModel('acme', 'acme-large')).toBe(false);
    expect(credentialSource(KEY_ENV)).toBeUndefined();
    expect(selectModel).not.toHaveBeenCalled();
  });

  it('rebuilds the active provider after its stored key is removed', async () => {
    await storeCredential(KEY_ENV, 'secret');
    const { controller, selectModel } = setup({ active: CATALOG_MODEL });
    expect(controller.providers()[0]).toMatchObject({ canSetKey: true, canDisconnect: true });
    expect(await controller.disconnectProvider('acme')).toBe(true);
    expect(credentialSource(KEY_ENV)).toBeUndefined();
    expect(selectModel).toHaveBeenCalledWith('acme-large');
  });

  it('leaves environment keys to the shell', async () => {
    vi.stubEnv(KEY_ENV, 'from-shell');
    const { controller } = setup();
    expect(controller.providers()[0]).toMatchObject({ canSetKey: false, canDisconnect: false });
    expect(await controller.disconnectProvider('acme')).toBe(false);
  });

  it('removes a configured model from config.yaml and the running config', async () => {
    await fs.mkdir(path.dirname(configPath()), { recursive: true });
    await fs.writeFile(
      configPath(),
      'llm:\n  models:\n    - id: local\n      provider: openai-compatible\n      model: qwen\n',
    );
    const { config, controller } = setup();
    expect(await controller.removeConfiguredModel('local')).toBe(true);
    expect(config.llm.models).toEqual([]);
    expect(await fs.readFile(configPath(), 'utf8')).not.toContain('local');
  });

  it('refuses to remove a model that is active, unknown, or in use by a task', async () => {
    const busy = setup({ taskRunning: true });
    expect(await busy.controller.removeConfiguredModel('local')).toBe(false);
    const inUse = setup({ active: { id: 'local', provider: 'openai-compatible', model: 'qwen' } });
    expect(await inUse.controller.removeConfiguredModel('local')).toBe(false);
    expect(await inUse.controller.removeConfiguredModel('missing')).toBe(false);
    expect(busy.config.llm.models).toHaveLength(1);
    expect(inUse.config.llm.models).toHaveLength(1);
  });
});
