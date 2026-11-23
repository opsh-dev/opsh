import type { HostConfig, OpshConfig } from '../config/types.js';
import { saveHostsFile } from '../config/loader.js';
import { authPath, configPath, rulesDir } from '../config/paths.js';
import { ConnectionManager } from '../ssh/manager.js';
import { Redactor } from '../safety/redaction.js';
import { ApprovalManager } from '../safety/approval.js';
import { InMemorySudo } from '../safety/sudo.js';
import { ToolExecutor } from '../tools/executor.js';
import { availableModels, modelApiKeyEnv, modelDisplay, modelKeySource } from '../llm/registry.js';
import { findCatalogProvider, getModelCatalog, type CatalogProvider } from '../llm/catalog.js';
import { refreshModelCatalogIfStale, type CatalogLoadResult } from '../llm/catalogSource.js';
import { removeModelFromConfig } from '../config/modelConfig.js';
import { storeCredential, deleteCredential, credentialSource } from '../llm/credentials.js';
import { resolveTarget, targetCountLabel } from '../core/target.js';
import type { PaletteView } from './help.js';
import { countLabel, type Tone } from './format.js';
import type { CommandMenuKind, UIState } from './state.js';
import { UIStore } from './store.js';
import { InteractionController } from './interactionController.js';
import { dispatchSlash } from './commands.js';
import { Reporter } from './reports.js';
import { TranscriptStream } from './transcriptStream.js';
import { HostController } from './hostController.js';
import { AgentRuntime } from './agentRuntime.js';
import { NavigationController } from './navigationController.js';
import { CommandMenuController } from './commandMenuController.js';
import type { ModelChoice, ProviderChoice } from './commandMenu.js';
import { buildModelChoices, providerHasUsableKey } from './modelChoices.js';
import { UiPreferences } from './preferences.js';
import { loadCustomThemes } from './theme.js';
import { createServices } from './bootstrap.js';
import type { HostFormValues, TranscriptItem } from './types.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Approver,
  HostView,
} from '../core/types.js';
import type { SshSecretPrompts } from '../ssh/connection.js';

export class AppController implements Approver, SshSecretPrompts {
  private store = new UIStore();
  private preferences = new UiPreferences();
  private clipboard?: (text: string) => Promise<void>;
  private nav = new NavigationController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    runPrompt: (input) => {
      void this.runPrompt(input);
    },
    hostCount: () => this.hostConfigs.length,
    // Before init the TUI is not interactive and state.json must stay untouched.
    persistTheme: (theme) => {
      if (this.state.ready) this.preferences.setTheme(theme);
    },
    persistSidebarWidth: (width) => {
      if (this.state.ready) this.preferences.setSidebarWidth(width);
    },
    persistSidebarHidden: (hidden) => {
      if (this.state.ready) this.preferences.setSidebarHidden(hidden);
    },
  });
  private hostsUi = new HostController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    hosts: () => this.hostConfigs,
    groups: () => this.groups,
    setGroups: (groups) => this.setGroups(groups),
    manager: () => this.manager,
    projectHostNames: () => this.projectHostNames,
    configFile: () => this.configFile,
    selectedHostName: () => this.selectedHostName(),
    syncHosts: () => this.syncHosts(),
    recomputeTarget: () => this.recomputeTarget(),
    persistHosts: () => this.persistHosts(),
    enqueueInteraction: (interaction) => this.dialogs.enqueueInteraction(interaction),
  });
  private dialogs = new InteractionController({
    getState: () => this.state,
    update: (patch: Partial<UIState>) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    deleteHost: (name) => this.hostsUi.deleteHost(name),
    createGroup: (name) => this.hostsUi.createGroup(name),
    renameGroup: (oldName, name) => this.hostsUi.renameGroup(oldName, name),
    deleteGroup: (name) => this.hostsUi.deleteGroup(name),
    saveHostForm: (mode, originalName, values) => this.hostsUi.saveHostForm(mode, originalName, values),
    getPrivateKeys: () => this.privateKeys,
    setPrivateKeys: (keys) => {
      this.privateKeys = keys;
    },
    isInitialized: () => Boolean(this.config),
  });
  private reporter = new Reporter({
    getState: () => this.state,
    hostCount: () => this.hostConfigs.length,
    report: (title, text, tone, footer) => this.report(title, text, tone, footer),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    addTranscript: (item) => this.addTranscript(item),
    nextTranscriptId: () => this.nextTranscriptId(),
    contextMessages: () => this.runtime.contextMessages(),
    contextView: () => this.runtime.contextView(),
    activeModel: () => this.runtime.model,
    config: () => this.config,
  });
  private stream = new TranscriptStream({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    addTranscript: (item) => this.addTranscript(item),
    nextTranscriptId: () => this.nextTranscriptId(),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
  });
  private runtime = new AgentRuntime({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    addTranscript: (item) => this.addTranscript(item),
    nextTranscriptId: () => this.nextTranscriptId(),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    config: () => this.config,
    hosts: () => this.hostConfigs,
    manager: () => this.manager,
    executor: () => this.executor,
    approvals: () => this.approvals,
    redactor: () => this.redactor,
    stream: () => this.stream,
    enqueueInteraction: (interaction) => this.dialogs.enqueueInteraction(interaction),
    preferences: () => this.preferences,
  });
  private commandMenu = new CommandMenuController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    models: () => this.commandModels(),
    removableModels: () => this.removableModels(),
    providers: () => this.providerChoices(),
    applyTarget: (expression) => this.applyTarget(expression),
    selectModel: (id) => this.selectModel(id),
    ensureProviderKey: (providerId) => this.ensureProviderKey(providerId),
    selectCatalogModel: (providerId, modelId) => this.selectCatalogModel(providerId, modelId),
    updateProviderKey: (providerId) => this.updateProviderKey(providerId),
    disconnectProvider: (providerId) => this.disconnectProvider(providerId),
    removeConfiguredModel: (id) => this.removeConfiguredModel(id),
    setEffort: (value) => this.setEffort(value),
    requestApprovalMode: (mode) => this.requestApprovalMode(mode),
    connectCommand: (arg) => this.connectCommand(arg),
    disconnectCommand: (arg) => this.disconnectCommand(arg),
    reconnectCommand: (arg) => this.reconnectCommand(arg),
    runDirect: (raw) => this.runDirect(raw),
    openHostForm: (mode, defaults, hosts) => this.openHostForm(mode, defaults, hosts),
    requestDeleteHost: (name, hosts) => this.requestDeleteHost(name, hosts),
    openGroupPrompt: (mode, originalName, hosts) => this.openGroupPrompt(mode, originalName, hosts),
    requestDeleteGroup: (name, hosts) => this.requestDeleteGroup(name, hosts),
    moveHostToGroup: (hostName, groupName) => this.moveHostToGroup(hostName, groupName),
    shiftGroup: (source, delta) => this.shiftGroup(source, delta),
  });

  private get state(): UIState {
    return this.store.getSnapshot();
  }

  private config!: OpshConfig;
  private configFile = '';
  private projectFile?: string;
  private warnings: string[] = [];
  private manager!: ConnectionManager;
  private redactor!: Redactor;
  private approvals!: ApprovalManager;
  private sudo!: InMemorySudo;
  private executor!: ToolExecutor;
  private hostConfigs: HostConfig[] = [];
  private groups: string[] = [];
  private privateKeys: string[] = [];
  private projectHostNames = new Set<string>();
  private seenHostErrors = new Set<string>();
  private cancelArmTimer?: ReturnType<typeof setTimeout>;
  private catalogStatus?: CatalogLoadResult;

  private commandModels(): ModelChoice[] {
    if (!this.config) return [];
    return buildModelChoices(
      availableModels(this.config.llm),
      getModelCatalog(),
      this.state.modelId || this.config.llm.active,
      providerHasUsableKey,
    );
  }

  private removableModels(): ModelChoice[] {
    if (!this.config) return [];
    return this.config.llm.models.map((model) => ({
      id: model.id,
      label: model.label ?? model.id,
    }));
  }

  private providerChoices(): ProviderChoice[] {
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

  private async promptAndStoreKey(provider: CatalogProvider): Promise<boolean> {
    if (!provider.apiKeyEnv) return true;
    let key: string;
    try {
      key = await this.dialogs.requestSecret(
        'Model API key',
        `${provider.name} API key (${provider.apiKeyEnv}):`,
        provider.name,
        undefined,
        `Stored in ${authPath()} with mode 0600. Enter saves · Esc cancels.`,
      );
    } catch {
      return false;
    }
    if (!key.trim()) return false;
    try {
      await storeCredential(provider.apiKeyEnv, key);
      this.notice(`Saved ${provider.name} API key in ${authPath()}.`, 'success');
    } catch (error) {
      this.notice(
        `Could not save ${provider.name} API key: ${(error as Error).message}. It is still used for this session.`,
        'warn',
      );
    }
    return true;
  }

  private warnAboutCatalog(): void {
    if (!this.catalogStatus || this.catalogStatus.source === 'network' || this.catalogStatus.source === 'cache') {
      return;
    }
    const detail = this.catalogStatus.error ? ` ${this.catalogStatus.error}` : '';
    if (this.catalogStatus.source === 'empty') {
      this.notice(
        `Could not load the model catalog.${detail} No bundled defaults are available. Add a model under llm.models in ${configPath()}.`,
        'warn',
      );
      return;
    }
    this.notice(
      `Could not load the model catalog.${detail} Showing bundled model defaults while opsh retries in the background. Add other models under llm.models in ${configPath()}, or run /models again after reconnecting.`,
      'warn',
    );
  }

  terminalTitleEnabled(): boolean {
    return this.config?.ui.terminalTitle ?? true;
  }

  getSnapshot = (): UIState => this.store.getSnapshot();

  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener);

  showNotice(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.notice(text, tone);
  }

  /** Show a temporary top-right notification that does not enter the transcript. */
  showToast(text: string, tone: Tone = 'info', durationMs = 3000): void {
    this.store.showToast(text, tone, durationMs);
  }

  dismissToast(): void {
    this.store.dismissToast();
  }

  update(patch: Partial<UIState>): void {
    this.store.update(patch);
  }

  private nextTranscriptId(): string {
    return this.store.nextTranscriptId();
  }

  private addTranscript(item: TranscriptItem): void {
    this.store.addTranscript(item);
  }

  notice(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.store.notice(text, tone);
  }

  /** Add a titled, bordered report for structured command output. */
  report(
    title: string,
    text: string,
    tone: 'info' | 'warn' | 'error' | 'success' = 'info',
    footer?: string,
  ): void {
    this.store.report(title, text, tone, footer);
  }

  finishCommand(command: string, start: number): void {
    this.store.finishCommand(command, start);
  }

  error(text: string): void {
    this.store.error(text);
  }

  async init(): Promise<void> {
    try {
      const services = await createServices({
        approver: this,
        prompts: this,
        promptSecret: (title, label, host, signal) => this.requestSecret(title, label, host, signal),
        notice: (text, tone) => this.notice(text, tone),
      });

      const themeLoad = await loadCustomThemes();
      this.config = services.config;
      this.configFile = services.configFile;
      this.projectFile = services.projectFile;
      this.warnings = [...services.warnings, ...themeLoad.warnings];
      this.projectHostNames = services.projectHostNames;
      this.hostConfigs = services.hostConfigs;
      this.groups = services.groups;
      this.privateKeys = services.privateKeys;
      this.redactor = services.redactor;
      this.approvals = services.approvals;
      this.sudo = services.sudo;
      this.manager = services.manager;
      this.executor = services.executor;
      this.catalogStatus = services.catalogStatus;
      this.preferences = new UiPreferences(services.savedState, (message) =>
        this.notice(message, 'warn'),
      );
      this.manager.on('status', (view?: HostView) => {
        this.syncHosts();
        if (!view) return;
        if ((view.status === 'error' || view.status === 'auth-failed') && view.error) {
          const key = `${view.host.name}:${view.error}`;
          if (!this.seenHostErrors.has(key)) {
            this.seenHostErrors.add(key);
            this.error(`${view.host.name}: ${view.error}`);
          }
        }
      });
      this.manager.on('hosts', () => this.syncHosts());
      this.runtime.restore();

      const target = resolveTarget('all', this.hostConfigs);
      this.update({
        ready: true,
        hosts: this.orderedHosts(),
        groups: this.groups,
        modelId: this.runtime.model?.id ?? '',
        modelLabel: modelDisplay(this.runtime.model),
        effort: this.runtime.modelEffort,
        themeId: this.preferences.theme,
        sidebarWidth: this.preferences.sidebarWidth,
        sidebarHidden: this.preferences.sidebarHidden,
        targetExpression: 'all',
        targetHosts: target.hosts.map((host) => host.name),
        targetLabel: targetCountLabel('all', target.hosts.length, this.hostConfigs.length),
        approvalMode: this.config.approval.profile,
        approvalLocked: this.config.approval.profile === 'plan',
        lastAuditPath: this.config.audit.path,
      });
      if (this.warnings.length) for (const warning of this.warnings) this.notice(warning, 'warn');
      this.notice(
        `opsh ready · ${countLabel(this.hostConfigs.length, 'host')} · ${this.runtime.model?.label ?? this.runtime.model?.id ?? '(no model configured)'}`,
        'success',
      );
      this.warnAboutCatalog();
      const keyStatus = modelKeySource(this.runtime.model);
      const keyEnv = modelApiKeyEnv(this.runtime.model);
      if (this.runtime.model && keyStatus === 'missing' && keyEnv) {
        this.notice(
          `No API key for model "${this.runtime.model.id}". Set ${keyEnv}, or choose the provider in /models to store a key.`,
          'warn',
        );
      }
      if (this.projectFile) this.notice(`Project config merged: ${this.projectFile}`, 'info');
      this.manager
        .connectAllEager()
        .catch((error) => this.error(`Eager connect: ${(error as Error).message}`));
    } catch (error) {
      this.update({ ready: false, startupError: (error as Error).message });
      throw error;
    }
  }

  /**
   * Hosts in `hostConfigs` order. The connection manager keeps its own map,
   * but the sidebar index and every host action must agree on one order.
   */
  private orderedHosts(): HostView[] {
    const views = new Map(this.manager.list().map((view) => [view.host.name, view]));
    const ordered: HostView[] = [];
    for (const host of this.hostConfigs) {
      const view = views.get(host.name);
      if (view) {
        ordered.push(view);
        views.delete(host.name);
      }
    }
    // Defensive: keep any manager entries that are not in hostConfigs visible.
    ordered.push(...views.values());
    return ordered;
  }

  private syncHosts(): void {
    this.update({ hosts: this.orderedHosts() });
  }

  password(host: string, label: string, signal?: AbortSignal): Promise<string> {
    return this.dialogs.requestSecret('SSH authentication', `${label} for ${host}:`, host, signal);
  }

  passphrase(host: string, keyPath: string, signal?: AbortSignal): Promise<string> {
    return this.dialogs.requestSecret('SSH key passphrase', `Passphrase for ${keyPath} (${host}):`, host, signal);
  }

  async runPrompt(raw: string): Promise<void> {
    const prompt = raw.trim();
    if (!prompt) return;
    if (prompt.startsWith('/')) {
      await this.handleSlash(prompt);
      return;
    }
    return this.runtime.runPrompt(raw);
  }

  async runDirect(raw: string): Promise<void> {
    return this.runtime.runDirect(raw);
  }

  showContext(): void {
    this.reporter.showContext();
  }

  resetSession(): boolean {
    if (this.state.taskRunning) {
      this.error('Cannot reset while a task is running. Stop it with /stop or Esc twice.');
      return false;
    }
    this.runtime.clearContext();
    this.stream.resetStreaming();
    this.update({
      transcript: [],
      turns: {},
      activeTurnId: undefined,
      scrollBack: 0,
      showWelcome: false,
    });
    return true;
  }

  showStatus(): void {
    this.reporter.showStatus();
  }

  setEffort(value: string): void {
    this.runtime.setEffort(value);
  }

  requestApprovalMode(arg: string): void {
    this.runtime.requestApprovalMode(arg);
  }

  openCommandMenu(kind: CommandMenuKind): void {
    if (kind === 'model') refreshModelCatalogIfStale();
    this.commandMenu.open(kind);
  }

  backCommandMenu(): void {
    this.commandMenu.back();
  }

  closeCommandMenu(): void {
    this.commandMenu.close();
  }

  commandMenuMove(delta: number): void {
    this.commandMenu.move(delta);
  }

  setCommandMenuIndex(index: number): void {
    this.commandMenu.setIndex(index);
  }

  toggleCommandMenuItem(): void {
    this.commandMenu.toggle();
  }

  chooseCommandMenuItem(): void {
    this.commandMenu.choose();
  }

  setCommandMenuInput(value: string): void {
    this.commandMenu.setInput(value);
  }

  focusCommandMenuInput(focused: boolean): void {
    this.commandMenu.focusInput(focused);
  }

  submitCommandMenuInput(): void {
    this.commandMenu.submitInput();
  }

  async handleSlash(raw: string): Promise<void> {
    await dispatchSlash(raw, this);
  }

  hostCount(): number {
    return this.hostConfigs.length;
  }

  allHostsTargeted(): boolean {
    return this.hostConfigs.length > 0 && this.state.targetHosts.length === this.hostConfigs.length;
  }

  applyTarget(expression: string): void {
    const resolved = resolveTarget(expression, this.hostConfigs);
    if (resolved.missingTerms.length) {
      this.notice(`No match for: ${resolved.missingTerms.join(', ')}`, 'warn');
    }
    if (resolved.hosts.length === 0) {
      this.error(`Target "${expression}" resolved to zero hosts.`);
      return;
    }
    this.update({
      targetExpression: resolved.expression,
      targetHosts: resolved.hosts.map((host) => host.name),
      targetLabel: targetCountLabel(resolved.expression, resolved.hosts.length, this.hostConfigs.length),
    });
  }

  async selectModel(id: string): Promise<void> {
    await this.runtime.selectModel(id);
  }

  async ensureProviderKey(providerId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    if (!provider) {
      this.error(`Unknown provider preset "${providerId}". Open /models again.`);
      return false;
    }
    if (!provider.apiKeyEnv) return true;
    const status = provider.models[0] ? modelKeySource(provider.models[0]) : 'missing';
    if (status !== 'missing') return true;
    const saved = await this.promptAndStoreKey(provider);
    if (!saved) {
      this.notice(`No API key was stored for ${provider.name}.`, 'warn');
      return false;
    }
    return true;
  }

  async selectCatalogModel(providerId: string, modelId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    const model = provider?.models.find((item) => item.id === modelId);
    if (!provider || !model) {
      this.error(`Unknown provider preset "${providerId}". Open /models again.`);
      return false;
    }
    if (provider.apiKeyEnv && modelKeySource(model) === 'missing') {
      const saved = await this.promptAndStoreKey(provider);
      if (!saved) {
        this.notice(`Model not selected. No API key was stored for ${provider.name}.`, 'warn');
        return false;
      }
    }
    await this.runtime.selectModel(modelId);
    return this.runtime.model?.id === modelId;
  }

  async updateProviderKey(providerId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    if (!provider?.apiKeyEnv) {
      this.error(`Provider preset "${providerId}" does not use an API key.`);
      return false;
    }
    return this.promptAndStoreKey(provider);
  }

  async disconnectProvider(providerId: string): Promise<boolean> {
    const provider = findCatalogProvider(providerId);
    if (!provider?.apiKeyEnv) {
      this.error(`Provider preset "${providerId}" does not use an API key.`);
      return false;
    }
    const env = this.storedKeyEnv(provider);
    if (!env) {
      this.notice(
        `${provider.name} has no stored API key to remove. Environment keys are managed by your shell.`,
        'warn',
      );
      return false;
    }
    try {
      await deleteCredential(env);
    } catch (error) {
      this.error(`Could not remove the ${provider.name} API key: ${(error as Error).message}`);
      return false;
    }
    this.notice(`Removed the stored ${provider.name} API key from ${authPath()}.`, 'success');
    const active = this.runtime.model;
    if (active && provider.models.some((model) => model.id === active.id)) {
      // Rebuild the provider so a removed key cannot keep being used silently.
      await this.runtime.selectModel(active.id);
    }
    return true;
  }

  async removeConfiguredModel(id: string): Promise<boolean> {
    if (this.state.taskRunning) {
      this.error('Cannot remove a model while a task is running.');
      return false;
    }
    if (!this.config.llm.models.some((model) => model.id === id)) {
      this.error(`"${id}" is not a configured model.`);
      return false;
    }
    if (this.runtime.model?.id === id) {
      this.notice(`Switch to another model before removing "${id}".`, 'warn');
      return false;
    }
    const result = await removeModelFromConfig(id).catch((error: unknown) => {
      this.error(`Could not remove model "${id}": ${(error as Error).message}`);
      return undefined;
    });
    if (!result) return false;
    if (!result.removed) {
      if (result.reason === 'project') {
        this.notice(
          `"${id}" is defined in ${result.file}. Edit that file to remove it.`,
          'warn',
        );
      } else {
        this.notice(`Could not find "${id}" under llm.models in ${configPath()}.`, 'warn');
      }
      return false;
    }
    this.config.llm.models = this.config.llm.models.filter((model) => model.id !== id);
    this.notice(`Removed model "${id}" from ${result.file}.`, 'success');
    return true;
  }

  async connectCommand(arg: string): Promise<void> {
    await this.hostsUi.connectCommand(arg);
  }

  async disconnectCommand(arg: string): Promise<void> {
    await this.hostsUi.disconnectCommand(arg);
  }

  async reconnectCommand(arg: string): Promise<void> {
    await this.hostsUi.reconnectCommand(arg);
  }

  showAudit(): Promise<void> {
    return this.reporter.showAudit();
  }

  private clearCancelArm(): void {
    if (this.cancelArmTimer) {
      clearTimeout(this.cancelArmTimer);
      this.cancelArmTimer = undefined;
    }
    if (this.state.cancelArmed) this.update({ cancelArmed: false });
  }

  /** First Esc arms cancellation; a second Esc within the window cancels. */
  requestCancelWithEscape(): void {
    if (!this.state.taskRunning) return;
    if (this.state.cancelArmed) {
      this.cancelTask();
      return;
    }
    this.update({ cancelArmed: true });
    this.cancelArmTimer = setTimeout(() => {
      this.cancelArmTimer = undefined;
      if (this.state.cancelArmed) this.update({ cancelArmed: false });
    }, 2000);
    this.cancelArmTimer.unref?.();
  }

  cancelTask(): void {
    this.clearCancelArm();
    if (!this.state.taskRunning) return;
    this.runtime.cancel();
    if (this.state.interaction?.type === 'approval') this.respondApproval(false);
  }

  ctrlC(): void {
    if (this.state.input) this.setInput('');
  }

  requestExit(): void {
    this.update({ exitRequested: true });
  }

  setFocus(focus: 'input' | 'sidebar'): void {
    this.nav.setFocus(focus);
  }

  toggleFocus(): void {
    this.nav.toggleFocus();
  }

  toggleSidebar(): void {
    this.nav.toggleSidebar();
  }

  setSidebarHidden(hidden: boolean): void {
    this.nav.setSidebarHidden(hidden);
  }

  sidebarMove(delta: number): void {
    this.nav.sidebarMove(delta);
  }

  setSidebarWidth(width: number): void {
    this.nav.setSidebarWidth(width);
  }

  toggleSidebarTarget(): void {
    this.nav.toggleSidebarTarget();
  }

  selectSidebarHost(index: number): void {
    this.nav.selectSidebarHost(index);
  }

  selectedHostName(): string | undefined {
    return this.nav.selectedHostName();
  }

  setInput(input: string): void {
    this.nav.setInput(input);
  }

  submitInput(): void {
    this.nav.submitInput();
  }

  history(delta: number): void {
    this.nav.history(delta);
  }


  /** The TUI installs OpenTUI's native clipboard service for a running renderer. */
  setClipboard(writer: ((text: string) => Promise<void>) | undefined): void {
    this.clipboard = writer;
  }

  /** Copy an OpenTUI native selection without blocking its event stack. */
  copySelection(text: string): void {
    if (!text.trim()) return;
    const write = this.clipboard;
    if (!write) {
      this.showToast('Clipboard is not ready', 'error', 5000);
      return;
    }
    void Promise.resolve()
      .then(() => write(text))
      .then(
        () => this.showToast('Copied to clipboard', 'success'),
        (error) =>
          this.showToast(`Clipboard copy failed: ${(error as Error).message}`, 'error', 5000),
      );
  }

  toggleTurn(turnId?: string): void {
    this.nav.toggleTurn(turnId);
  }

  toggleActiveTurn(): void {
    this.nav.toggleTurn();
  }

  toggleTurnExpanded(turnId?: string): void {
    this.nav.toggleTurn(turnId);
  }

  toggleLastOutput(): void {
    this.nav.toggleLastOutput();
  }

  showThemes(): void {
    this.nav.openThemes();
  }

  closeThemes(): void {
    this.nav.closeThemes();
  }

  previewTheme(index: number): void {
    this.nav.previewTheme(index);
  }

  themeMove(delta: number): void {
    this.nav.themeMove(delta);
  }

  chooseTheme(): void {
    this.nav.chooseTheme();
  }

  openPalette(view: PaletteView = 'commands'): void {
    this.nav.openPalette(view);
  }

  closePalette(): void {
    this.nav.closePalette();
  }

  togglePaletteView(): void {
    this.nav.togglePaletteView();
  }

  setPaletteIndex(index: number): void {
    this.nav.setPaletteIndex(index);
  }

  paletteMove(delta: number): void {
    this.nav.paletteMove(delta);
  }

  choosePalette(): void {
    this.nav.choosePalette();
  }

  // Approval / interaction queue -------------------------------------------------
  async requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    return this.dialogs.requestApproval(request, signal);
  }

  respondApproval(approved: boolean): void {
    this.dialogs.respondApproval(approved);
  }

  submitApprovalAnswer(): void {
    this.dialogs.submitApprovalAnswer();
  }

  setAnswerIndex(index: number): void {
    this.dialogs.setAnswerIndex(index);
  }

  answerMove(delta: number): void {
    this.dialogs.answerMove(delta);
  }

  chooseAnswer(): void {
    this.dialogs.chooseAnswer();
  }

  backToAnswerChoices(): void {
    this.dialogs.backToAnswerChoices();
  }

  setApprovalDraft(text: string): void {
    this.dialogs.setApprovalDraft(text);
  }

  scrollApprovalDetail(delta: number, maxScroll: number): void {
    this.dialogs.scrollApprovalDetail(delta, maxScroll);
  }

  setApprovalDetailScroll(offset: number): void {
    this.dialogs.setApprovalDetailScroll(offset);
  }

  setApprovalAnswer(answer: string): void {
    this.dialogs.setApprovalAnswer(answer);
  }

  setApprovalMode(mode: 'decide' | 'edit-plan' | 'answer'): void {
    this.dialogs.setApprovalMode(mode);
  }

  respondConfirm(approved: boolean): void {
    this.dialogs.respondConfirm(approved);
  }

  cancelInteraction(): void {
    this.dialogs.cancelInteraction();
  }

  async requestSecret(title: string, label: string, host: string, signal?: AbortSignal): Promise<string> {
    return this.dialogs.requestSecret(title, label, host, signal);
  }

  setSecretValue(value: string): void {
    this.dialogs.setSecretValue(value);
  }

  submitSecret(): void {
    this.dialogs.submitSecret();
  }

  openHostForm(
    mode: 'add' | 'edit',
    defaults?: { group?: string; host?: string },
    hosts = false,
  ): void {
    this.dialogs.openHostForm(mode, defaults, hosts);
  }

  hostFormNext(delta: number): void {
    this.dialogs.hostFormNext(delta);
  }

  hostFormCycleAuth(delta: number): boolean {
    return this.dialogs.hostFormCycleAuth(delta);
  }

  hostFormKeyPathMove(delta: number): boolean {
    return this.dialogs.hostFormKeyPathMove(delta);
  }

  hostFormSetValue(value: string): void {
    this.dialogs.hostFormSetValue(value);
  }

  // Host management --------------------------------------------------------------
  saveHostForm(mode: 'add' | 'edit', originalName: string | undefined, values: HostFormValues): void {
    this.hostsUi.saveHostForm(mode, originalName, values);
  }

  requestDeleteHost(name?: string, hosts = false): void {
    this.hostsUi.requestDeleteHost(name, hosts);
  }

  openGroupPrompt(mode: 'create' | 'rename', originalName?: string, hosts = false): void {
    this.dialogs.openGroupPrompt(mode, originalName, hosts);
  }

  setGroupValue(value: string): void {
    this.dialogs.setGroupValue(value);
  }

  submitGroupPrompt(): void {
    this.dialogs.submitGroupPrompt();
  }

  requestDeleteGroup(name: string, hosts = false): void {
    this.hostsUi.requestDeleteGroup(name, hosts);
  }

  moveHostToGroup(hostName: string, groupName: string | null): void {
    this.hostsUi.moveHostToGroup(hostName, groupName);
  }

  moveGroup(source: string, target: string | null): void {
    this.hostsUi.moveGroup(source, target);
  }

  shiftGroup(source: string, delta: -1 | 1): void {
    this.hostsUi.shiftGroup(source, delta);
  }

  private async persistHosts(): Promise<void> {
    try {
      await saveHostsFile(this.hostConfigs, this.groups);
    } catch (error) {
      this.error(`Could not save hosts.yaml: ${(error as Error).message}`);
    }
  }

  private setGroups(groups: string[]): void {
    this.groups = groups;
    this.update({ groups });
  }

  private recomputeTarget(): void {
    if (this.state.targetExpression === 'manual') {
      const selected = this.state.targetHosts.filter((name) => this.hostConfigs.some((host) => host.name === name));
      this.update({
        targetHosts: selected,
        targetLabel: targetCountLabel('manual', selected.length, this.hostConfigs.length),
      });
      return;
    }
    try {
      const resolved = resolveTarget(this.state.targetExpression, this.hostConfigs);
      this.update({
        targetHosts: resolved.hosts.map((host) => host.name),
        targetLabel: targetCountLabel(resolved.expression, resolved.hosts.length, this.hostConfigs.length),
      });
    } catch {
      this.update({
        targetExpression: 'all',
        targetHosts: this.hostConfigs.map((host) => host.name),
        targetLabel: targetCountLabel('all', this.hostConfigs.length, this.hostConfigs.length),
      });
    }
  }

  async connectSelected(): Promise<void> {
    await this.hostsUi.connectSelected();
  }

  async disconnectSelected(): Promise<void> {
    await this.hostsUi.disconnectSelected();
  }

  async reconnectSelected(): Promise<void> {
    await this.hostsUi.reconnectSelected();
  }

  async shutdown(): Promise<void> {
    this.runtime.cancel();
    this.dialogs.cancelAll();
    this.sudo?.clear();
    await this.preferences.flush();
    await this.manager?.shutdown();
  }

  configForDisplay(): { configFile: string; rulesDir: string } {
    return { configFile: this.configFile, rulesDir: rulesDir() };
  }
}
