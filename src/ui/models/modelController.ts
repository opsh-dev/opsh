import { removeModelFromConfig } from '../../config/modelConfig.js';
import type { OpshConfig } from '../../config/types.js';
import { findCatalogProvider, getModelCatalog } from '../../llm/catalog.js';
import type { CatalogProvider } from '../../llm/catalogData.js';
import type { CatalogLoadResult } from '../../llm/catalogSource.js';
import type { LlmModelConfig } from '../../llm/config.js';
import { credentialSource, deleteCredential, storeCredential } from '../../llm/credentials.js';
import { availableModels, modelKeySource } from '../../llm/registry.js';
import { authPath, configPath } from '../../util/paths.js';
import type { Tone } from '../format.js';
import type { ModelChoice, ProviderChoice } from '../menu/menu.js';
import type { UIState } from '../state.js';
import { buildModelChoices, providerHasUsableKey } from './modelChoices.js';

export interface ModelControllerDeps {
  getState: () => UIState;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  /** Undefined until the controller has loaded its configuration. */
  config: () => OpshConfig | undefined;
  activeModel: () => LlmModelConfig | undefined;
  selectModel: (id: string) => Promise<void>;
  requestSecret: (
    title: string,
    label: string,
    host: string,
    signal?: AbortSignal,
    footer?: string,
  ) => Promise<string>;
}

/** Model and provider choices, stored API keys, and configured-model removal. */
export class ModelController {
  constructor(private readonly deps: ModelControllerDeps) {}

  choices(): ModelChoice[] {
    const config = this.deps.config();
    if (!config) return [];
    return buildModelChoices(
      availableModels(config.llm),
      getModelCatalog(),
      this.deps.getState().modelId || config.llm.active,
      providerHasUsableKey,
    );
  }

  removable(): ModelChoice[] {
    const config = this.deps.config();
    if (!config) return [];
    return config.llm.models.map((model) => ({
      id: model.id,
      label: model.label ?? model.id,
    }));
  }

  providers(): ProviderChoice[] {
    return getModelCatalog().map((provider) => {
      const hasEnvKey = provider.models.some((model) => modelKeySource(model) === 'env');
      return {
        id: provider.id,
        name: provider.name,
        canSetKey: Boolean(provider.apiKeyEnv) && !hasEnvKey,
        canDisconnect: Boolean(this.storedKeyEnv(provider)),
        models: provider.models.map((model) => ({
          id: model.id,
          label: model.label ?? model.id,
        })),
      };
    });
  }

  async ensureProviderKey(providerId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    if (!provider) {
      this.deps.error(`Unknown provider preset "${providerId}". Open /models again.`);
      return false;
    }
    if (!provider.apiKeyEnv) return true;
    const status = provider.models[0] ? modelKeySource(provider.models[0]) : 'missing';
    if (status !== 'missing') return true;
    const saved = await this.promptAndStoreKey(provider);
    if (!saved) {
      this.deps.notice(`No API key was stored for ${provider.name}.`, 'warn');
      return false;
    }
    return true;
  }

  async selectCatalogModel(providerId: string, modelId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    const model = provider?.models.find((item) => item.id === modelId);
    if (!provider || !model) {
      this.deps.error(`Unknown provider preset "${providerId}". Open /models again.`);
      return false;
    }
    if (provider.apiKeyEnv && modelKeySource(model) === 'missing') {
      const saved = await this.promptAndStoreKey(provider);
      if (!saved) {
        this.deps.notice(`Model not selected. No API key was stored for ${provider.name}.`, 'warn');
        return false;
      }
    }
    await this.deps.selectModel(modelId);
    return this.deps.activeModel()?.id === modelId;
  }

  async updateProviderKey(providerId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    if (!provider?.apiKeyEnv) {
      this.deps.error(`Provider preset "${providerId}" does not use an API key.`);
      return false;
    }
    return this.promptAndStoreKey(provider);
  }

  async disconnectProvider(providerId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    if (!provider?.apiKeyEnv) {
      this.deps.error(`Provider preset "${providerId}" does not use an API key.`);
      return false;
    }
    const env = this.storedKeyEnv(provider);
    if (!env) {
      this.deps.notice(
        `${provider.name} has no stored API key to remove. Environment keys are managed by your shell.`,
        'warn',
      );
      return false;
    }
    try {
      await deleteCredential(env);
    } catch (error) {
      this.deps.error(`Could not remove the ${provider.name} API key: ${(error as Error).message}`);
      return false;
    }
    this.deps.notice(`Removed the stored ${provider.name} API key from ${authPath()}.`, 'success');
    const active = this.deps.activeModel();
    if (active && provider.models.some((model) => model.id === active.id)) {
      // Rebuild the provider so a removed key cannot keep being used silently.
      await this.deps.selectModel(active.id);
    }
    return true;
  }

  async removeConfiguredModel(id: string): Promise<boolean> {
    if (this.deps.getState().taskRunning) {
      this.deps.error('Cannot remove a model while a task is running.');
      return false;
    }
    const config = this.deps.config();
    if (!config?.llm.models.some((model) => model.id === id)) {
      this.deps.error(`"${id}" is not a configured model.`);
      return false;
    }
    if (this.deps.activeModel()?.id === id) {
      this.deps.notice(`Switch to another model before removing "${id}".`, 'warn');
      return false;
    }
    const result = await removeModelFromConfig(id).catch((error: unknown) => {
      this.deps.error(`Could not remove model "${id}": ${(error as Error).message}`);
      return undefined;
    });
    if (!result) return false;
    if (!result.removed) {
      if (result.reason === 'project') {
        this.deps.notice(
          `"${id}" is defined in ${result.file}. Edit that file to remove it.`,
          'warn',
        );
      } else {
        this.deps.notice(`Could not find "${id}" under llm.models in ${configPath()}.`, 'warn');
      }
      return false;
    }
    config.llm.models = config.llm.models.filter((model) => model.id !== id);
    this.deps.notice(`Removed model "${id}" from ${result.file}.`, 'success');
    return true;
  }

  warnAboutCatalog(status: CatalogLoadResult): void {
    if (status.source === 'network' || status.source === 'cache') {
      return;
    }
    const detail = status.error ? ` ${status.error}` : '';
    if (status.source === 'empty') {
      this.deps.notice(
        `Could not load the model catalog.${detail} No bundled defaults are available. Add a model under llm.models in ${configPath()}.`,
        'warn',
      );
      return;
    }
    this.deps.notice(
      `Could not load the model catalog.${detail} Showing bundled model defaults while opsh retries in the background. Add other models under llm.models in ${configPath()}, or run /models again after reconnecting.`,
      'warn',
    );
  }

  private async promptAndStoreKey(provider: CatalogProvider): Promise<boolean> {
    if (!provider.apiKeyEnv) return true;
    let key: string;
    try {
      key = await this.deps.requestSecret(
        'Model API key',
        `${provider.name} API key (${provider.apiKeyEnv}):`,
        provider.name,
        undefined,
        `Stored in ${authPath()} with mode 0600.`,
      );
    } catch {
      return false;
    }
    if (!key.trim()) return false;
    try {
      await storeCredential(provider.apiKeyEnv, key);
      this.deps.notice(`Saved ${provider.name} API key in ${authPath()}.`, 'success');
    } catch (error) {
      this.deps.notice(
        `Could not save ${provider.name} API key: ${(error as Error).message}. It is still used for this session.`,
        'warn',
      );
    }
    return true;
  }

  /** The stored env name for a provider's key, if the key is not from the shell. */
  private storedKeyEnv(provider: CatalogProvider): string | undefined {
    const env = provider.apiKeyEnv;
    if (!env) return undefined;
    if (credentialSource(env) === 'stored') return env;
    // Gemini accepts either variable.
    if (env === 'GEMINI_API_KEY' && credentialSource('GOOGLE_API_KEY') === 'stored') {
      return 'GOOGLE_API_KEY';
    }
    return undefined;
  }
}
