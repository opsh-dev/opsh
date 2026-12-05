import process from 'node:process';
import { ensureInitialConfigFiles, loadConfig } from '../../config/loader.js';
import { configDir, statePath } from '../../util/paths.js';
import { loadState, saveState } from '../../config/state.js';
import {
  availableModels,
  findAnyModel,
  modelApiKeyEnv,
  modelDisplay,
  modelKeySource,
  pickInitialModel,
} from '../../llm/registry.js';
import { loadCredentials } from '../../llm/credentials.js';
import { loadModelCatalog } from '../../llm/catalogSource.js';
import { removeModelFromConfig } from '../../config/modelConfig.js';
import { resolveModel } from '../../llm/presets.js';
import { fail } from '../../startup.js';

export async function cmdModels(args: string[]): Promise<void> {
  if (args[0] === 'remove') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh models remove <id>');
    const result = await removeModelFromConfig(id);
    if (!result.removed) {
      if (result.reason === 'project') {
        fail(`opsh: model "${id}" is defined in ${result.file}. Edit that file to remove it.`);
      }
      fail(
        `opsh: model "${id}" is not defined under llm.models. Catalog models are removed by disconnecting the provider in /models.`,
      );
    }
    process.stdout.write(`opsh: removed model "${id}" from ${result.file}\n`);
    return;
  }
  await ensureInitialConfigFiles();
  await loadCredentials();
  const catalogStatus = await loadModelCatalog();
  const loaded = await loadConfig({ initialize: false });
  const state = await loadState();
  const models = availableModels(loaded.config.llm);
  const active = pickInitialModel(loaded.config.llm, state.activeModel);
  if (catalogStatus.source === 'fallback' || catalogStatus.source === 'empty') {
    const detail = catalogStatus.error ? ` ${catalogStatus.error}` : '';
    const fallback =
      catalogStatus.source === 'empty'
        ? 'No bundled defaults are available.'
        : 'Showing bundled model defaults.';
    process.stderr.write(
      `opsh: could not load the models.dev catalog.${detail} ${fallback} Add other models under llm.models in ${configDir()}/config.yaml.\n`,
    );
  }
  if (args[0] === 'use') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh models use <id>');
    if (!findAnyModel(loaded.config.llm, id)) {
      fail(`opsh: no configured or preset model with id "${id}". Run "opsh models list".`);
    }
    await saveState({ ...state, activeModel: id });
    process.stdout.write(`opsh: active model set to "${id}" (${statePath()})\n`);
    return;
  }
  if (args[0] !== undefined && args[0] !== 'list') {
    fail('opsh: usage: opsh models [list|use <id>|remove <id>]');
  }
  if (models.length === 0) {
    process.stdout.write(
      `opsh: no models configured. Use /models in the TUI to pick a provider preset, or add llm.models entries to ${configDir()}/config.yaml (see README.md).\n`,
    );
    if (active) process.stdout.write(`opsh: active preset model: ${modelDisplay(active)}\n`);
    return;
  }
  for (const raw of models) {
    const model = resolveModel(raw, loaded.config.llm);
    const keyEnv = modelApiKeyEnv(model);
    const status = modelKeySource(model);
    const keyState =
      status === 'env'
        ? 'key=set'
        : status === 'stored'
          ? 'key=stored'
          : status === 'missing'
            ? `key=MISSING(${keyEnv})`
            : 'key=none';
    process.stdout.write(
      `${model.id === active?.id ? '*' : ' '} ${model.id.padEnd(18)} ${model.provider.padEnd(18)} ${model.model.padEnd(28)} ${keyState}${model.baseURL ? `  ${model.baseURL}` : ''}\n`,
    );
  }
  process.stdout.write(`opsh: active model: ${modelDisplay(active)}\n`);
}
