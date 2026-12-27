import type { HostConfig, OpshConfig } from '../config/types.js';
import { saveHostsFile, userHosts } from '../config/loader.js';
import { Redactor } from '../safety/redaction.js';
import { modelApiKeyEnv, modelDisplay, modelKeySource } from '../llm/registry.js';
import { refreshModelCatalogIfStale } from '../llm/catalogSource.js';
import { resolveTarget, targetCountLabel } from '../core/target.js';
import { SessionController, type TabRuntimeBundle } from './session/sessionController.js';
import type { TabViewStore } from './session/tabView.js';
import type { SessionFile } from '../schema/session.js';
import { type Tone } from './format.js';
import type { MenuArgs, MenuKind } from './menu/types.js';
import type { UIState } from './state.js';
import { UIStore } from './store.js';
import type { UiTranscriptDeps } from './controllerDeps.js';
import { InteractionController } from './interaction/interactionController.js';
import { dispatchSlash } from './input/commands.js';
import type { SlashCommand } from './input/slash.js';
import { PALETTE_COMMANDS } from './menu/palette.js';
import {
  expandCustomCommand,
  loadCustomCommands,
  type CustomCommand,
} from '../agent/customCommands.js';
import { PromptHistoryStore } from './input/promptHistory.js';
import { Reporter } from './reports.js';
import { TranscriptStream } from './transcript/transcriptStream.js';
import { HostController } from './hosts/hostController.js';
import { AgentRuntime } from './agentRuntime.js';
import { NavigationController } from './navigationController.js';
import { MenuController } from './menu/menuController.js';
import { ModelController } from './models/modelController.js';
import { DialogViewController } from './dialogViewController.js';
import { SessionShortcuts } from './session/sessionShortcuts.js';
import { RunbookShortcuts } from './runbooks/runbookShortcuts.js';
import { findOutdatedDaemon } from '../update/daemon.js';
import { UpdateController } from './updateController.js';
import { UiPreferences } from './preferences.js';
import { loadCustomThemes } from './theme.js';
import { loadWorkspace } from '../agent/services.js';
import { formatMcpConfigIssues, loadMcpConfig, type LoadedMcpConfig } from '../config/mcp.js';
import { loadInstalledPackages, redactPackageSource, type LoadedPackages } from '../config/packages.js';
import type { McpStatusResult } from '../protocol/types.js';
import type { TaskServer } from '../client/discovery.js';
import { DaemonController } from './remote/daemonController.js';
import { LocalHostInventory } from './remote/hostInventory.js';
import type { HostConnections, TaskServerSource } from './remote/types.js';
import {
  deleteRunbook,
  formatSecretCommand,
  isRunbookId,
  loadRunbook,
  loadRunbooks,
  oneLine,
  parseVariableAssignments,
  resolveInvocationTarget,
  resolveVariables,
  runbookChoice,
  type RunbookDocument,
} from '../agent/runbooks.js';
import { resolveSecretVariables } from '../agent/runbookSecrets.js';
import {
  buildRunbookDraftFromTurn,
  formatRunbookDraftReview,
  formatRunbookDraftYaml,
  runbookFilePath,
  runbookPathExists,
  canSaveTurnAsRunbook,
  saveRunbookYaml,
  suggestRunbookId,
  type RunbookDraft,
  type RunbookSaveLocation,
} from '../agent/runbookSave.js';
import type { McpChoice, PackageChoice, RunbookChoice } from './menu/menu.js';
import type { TranscriptItem } from './transcript/types.js';
import type { HostView } from '../core/types.js';

/** Drop `/run` options so the tab title starts at the actual command. */
function directCommandTitle(raw: string): string {
  let rest = raw.trim();
  for (;;) {
    const flag = /^--(?:sudo|timeout)(?:\s+\S+)?(?:\s+|$)/.exec(rest);
    if (!flag) break;
    rest = rest.slice(flag[0].length);
  }
  return rest.trim();
}

/**
 * Wires the UI's focused controllers together. `App.tsx` and `keys.ts` call
 * those controllers directly; a method belongs here only when one action must
 * coordinate several of them.
 */
export class AppController {
  private store = new UIStore();
  private preferences = new UiPreferences();
  private clipboard?: (text: string) => Promise<void>;
  private readonly uiDeps: UiTranscriptDeps = {
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    addTranscript: (item) => this.addTranscript(item),
    nextTranscriptId: () => this.nextTranscriptId(),
  };
  private promptHistory = new PromptHistoryStore((message) => this.notice(message, 'warn'));
  private pendingPromptCursor?: 'start' | 'end';
  readonly nav = new NavigationController({
    ...this.uiDeps,
    runPrompt: (input) => {
      void this.runPrompt(input);
    },
    hostCount: () => this.hostConfigs.length,
    history: () => this.promptHistory.all,
    appendHistory: (text) => this.promptHistory.append(text),
    recallHistory: (input, cursor) => {
      this.pendingPromptCursor = cursor;
      this.update({ input });
    },
    // Before init the TUI is not interactive and state.json must stay untouched.
    persistSidebarWidth: (width) => {
      if (this.state.ready) this.preferences.setSidebarWidth(width);
    },
    persistSidebarHidden: (hidden) => {
      if (this.state.ready) this.preferences.setSidebarHidden(hidden);
    },
  });
  readonly hostsUi = new HostController({
    ...this.uiDeps,
    hosts: () => this.hostConfigs,
    groups: () => this.groups,
    setGroups: (groups) => this.setGroups(groups),
    manager: () => this.hostConnections(),
    projectHostNames: () => this.projectHostNames,
    configFile: () => this.configFile,
    selectedHostName: () => this.nav.selectedHostName(),
    syncHosts: () => this.syncHosts(),
    recomputeTarget: () => this.recomputeTarget(),
    persistHosts: () => this.persistHosts(),
    enqueueInteraction: (interaction) => this.dialogs.enqueueInteraction(interaction),
  });
  readonly dialogs = new InteractionController({
    ...this.uiDeps,
    setSessionAttention: (id, attention) => {
      this.sessions.setSessionAttention(id, attention);
    },
    sessionTitle: (id) => this.sessions.titleFor(id),
    deleteHost: (name) => this.hostsUi.deleteHost(name),
    deleteSession: (id, title) => this.sessions.remove(id, title),
    createGroup: (name) => this.hostsUi.createGroup(name),
    renameGroup: (oldName, name) => this.hostsUi.renameGroup(oldName, name),
    deleteGroup: (name) => this.hostsUi.deleteGroup(name),
    saveHostForm: (mode, originalName, values) => this.hostsUi.saveHostForm(mode, originalName, values),
    isProjectHost: (name) => this.projectHostNames.has(name),
    getPrivateKeys: () => this.privateKeys,
    setPrivateKeys: (keys) => {
      this.privateKeys = keys;
    },
    isInitialized: () => Boolean(this.config),
  });
  private reporter = new Reporter({
    ...this.uiDeps,
    hostCount: () => this.hostConfigs.length,
    openReport: (title, body, subtitle) => this.views.openReport(title, body, subtitle),
    contextMessages: () => this.runtime.contextMessages(),
    contextView: () => this.runtime.contextView(),
    activeModel: () => this.runtime.model,
    config: () => this.config,
    redactor: () => this.redactor,
    customCommands: () => this.customCommands,
    mcp: () => ({ servers: this.mcpChoices(), issues: this.mcpIssues() }),
    packages: () => ({ packages: this.packageChoices(), issues: this.packageIssues() }),
  });
  readonly updates = new UpdateController({
    ...this.uiDeps,
    outdatedDaemon: async (installed) => (await findOutdatedDaemon(installed))?.version,
  });
  private stream = new TranscriptStream({
    ...this.uiDeps,
  });
  /** Placeholder until the first tab is created; replaced by the active tab. */
  private runtime = new AgentRuntime({
    ...this.uiDeps,
    config: () => this.config,
    redactor: () => this.redactor,
    stream: () => this.stream,
    enqueueInteraction: (interaction) => this.dialogs.enqueueInteraction(interaction),
    preferences: () => this.preferences,
    backend: () => undefined,
  });
  readonly sessions = new SessionController({
    ...this.uiDeps,
    resetStreaming: () => this.stream?.resetStreaming(),
    redactor: () => this.redactor,
    runtime: () => this.runtime,
    autoTitle: () => this.config.app.autoTitle,
    onActivate: () => this.dialogs.syncActiveSession(),
    createTab: (id, view, file) => this.createTabRuntime(id, view, file),
    taskRunningElsewhere: (id) => this.daemonUi?.activeRunFor(id) !== undefined,
    setActiveRuntime: (runtime, stream) => {
      this.runtime = runtime as AgentRuntime;
      this.stream = stream;
    },
    hostConfigs: () => this.hostConfigs,
    hiddenSessionIds: () => this.preferences.hiddenSessionIds,
    openSessionIds: () => this.preferences.openSessionIds,
    setOpenSessionIds: (ids) => this.preferences.setOpenSessionIds(ids),
  });
  private models = new ModelController({
    ...this.uiDeps,
    config: () => this.config,
    activeModel: () => this.runtime.model,
    selectModel: (id) => this.runtime.selectModel(id),
    requestSecret: (title, label, host, signal, footer) =>
      this.dialogs.requestSecret(title, label, host, signal, footer),
  });
  readonly menu = new MenuController({
    ...this.uiDeps,
    models: () => this.models.choices(),
    removableModels: () => this.models.removable(),
    runbooks: () => this.runbookChoices(),
    runRunbook: (id, variables) => this.runRunbook(id, variables),
    canSaveRunbook: (turnId) => {
      const turn = this.sessions.turnFor(turnId);
      return turn !== undefined && canSaveTurnAsRunbook(turn);
    },
    saveRunbookFromTurn: (turnId) => this.saveRunbookFromTurn(turnId),
    chooseRunbookSaveLocation: (location) => this.chooseRunbookSaveLocation(location),
    providers: () => this.models.providers(),
    mcpServers: () => this.mcpChoices(),
    mcpIssues: () => this.mcpIssues(),
    packages: () => this.packageChoices(),
    packageIssues: () => this.packageIssues(),
    sessions: () => [...this.sessions.choices()],
    currentSessionId: () => this.sessions.currentId(),
    treeTurns: () => this.sessions.treeTurns(),
    leafId: () => this.sessions.leafId(),
    switchLeaf: (turnId) => this.sessions.switchLeaf(turnId),
    forkFrom: (turnId) => this.sessions.forkFrom(turnId),
    copyTurnPrompt: (turnId) => this.copyTurnPrompt(turnId),
    currentLabel: () => this.sessions.currentLabel(),
    labelLeaf: (label) => this.sessions.labelLeaf(label),
    resumeSession: (id) => this.sessions.resume(id),
    applyTarget: (expression) => this.applyTarget(expression),
    selectModel: (id) => this.selectModel(id),
    ensureProviderKey: (providerId) => this.models.ensureProviderKey(providerId),
    selectCatalogModel: (providerId, modelId) => this.models.selectCatalogModel(providerId, modelId),
    updateProviderKey: (providerId) => this.models.updateProviderKey(providerId),
    disconnectProvider: (providerId) => this.models.disconnectProvider(providerId),
    removeConfiguredModel: (id) => this.models.removeConfiguredModel(id),
    setEffort: (value) => this.setEffort(value),
    requestApprovalMode: (mode) => this.requestApprovalMode(mode),
    applyTheme: (id) => {
      this.update({ themeId: id });
      if (this.state.ready) this.preferences.setTheme(id);
    },
    runPrompt: (input) => void this.runPrompt(input),
    customCommands: () =>
      this.customCommands.map((entry) => ({
        command: `/${entry.name}`,
        description: entry.argumentHint
          ? `${entry.description} · ${entry.argumentHint}`
          : entry.description,
      })),
    connectCommand: (arg) => this.hostsUi.connectCommand(arg),
    disconnectCommand: (arg) => this.hostsUi.disconnectCommand(arg),
    reconnectCommand: (arg) => this.hostsUi.reconnectCommand(arg),
    runDirect: (raw) => this.runDirect(raw),
    toggleTarget: (host) => this.toggleSidebarTarget(host),
    openHostForm: (mode, defaults, hosts) => this.dialogs.openHostForm(mode, defaults, hosts),
    requestDeleteHost: (name, hosts) => this.hostsUi.requestDeleteHost(name, hosts),
    openGroupPrompt: (mode, originalName, hosts) => this.dialogs.openGroupPrompt(mode, originalName, hosts),
    requestDeleteGroup: (name, hosts) => this.hostsUi.requestDeleteGroup(name, hosts),
    newSession: () => void this.sessions.newSession(),
    renameSession: (id, title) => void this.sessions.rename(id, title),
    copySessionId: (id) => this.copySelection(id),
    requestDeleteSession: (id, title) => this.requestDeleteSession(id, title),
    closeSessionTab: (id) => void this.sessions.hide(id),
    moveHostToGroup: (hostName, groupName) => this.hostsUi.moveHostToGroup(hostName, groupName),
    shiftGroup: (source, delta) => this.hostsUi.shiftGroup(source, delta),
  });

  readonly views = new DialogViewController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    copySelection: (text) => this.copySelection(text),
    cancelBtw: () => this.runtime.cancelBtw(),
  });
  readonly sessionShortcuts = new SessionShortcuts({
    ...this.uiDeps,
    sessions: () => this.sessions,
    menu: () => this.menu,
    showToast: (text, tone, durationMs) => this.showToast(text, tone, durationMs),
  });
  readonly runbookShortcuts = new RunbookShortcuts({
    ...this.uiDeps,
    runbooks: () => ({
      remove: (id, name) => this.removeRunbook(id, name),
    }),
    menu: () => this.menu,
    showToast: (text, tone, durationMs) => this.showToast(text, tone, durationMs),
  });

  private get state(): UIState {
    return this.store.getSnapshot();
  }

  private config!: OpshConfig;
  private configFile = '';
  private projectFile?: string;
  private warnings: string[] = [];
  /** Host metadata; connections belong to the task server. */
  private inventory = new LocalHostInventory([], () => this.syncHosts());
  /** Where tasks run and hosts connect: the shared daemon or this TUI's private server. */
  private server?: TaskServer;
  private daemonUi?: DaemonController;
  private servers?: TaskServerSource;
  private redactor!: Redactor;
  private hostConfigs: HostConfig[] = [];
  private groups: string[] = [];
  private runbooks: RunbookDocument[] = [];
  private customCommands: CustomCommand[] = [];
  private mcpConfig!: LoadedMcpConfig;
  private mcpStatus?: McpStatusResult;
  private loadedPackages: LoadedPackages = {
    packages: [],
    warnings: [],
    declarations: [],
    files: { user: '', project: '' },
  };
  private pendingRunbookSave?: { draft: RunbookDraft; suggestedId: string };
  private privateKeys: string[] = [];
  private projectHostNames = new Set<string>();
  private shadowedHosts: HostConfig[] = [];
  private seenHostErrors = new Set<string>();
  private cancelArmTimer?: ReturnType<typeof setTimeout>;

  terminalTitleEnabled(): boolean {
    return this.config?.ui.terminalTitle ?? true;
  }

  getSnapshot = (): UIState => this.store.getSnapshot();

  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener);

  /** Show a temporary top-right notification that does not enter the transcript. */
  showToast(text: string, tone: Tone = 'info', durationMs = 3000): void {
    this.store.showToast(text, tone, durationMs);
  }

  dismissToast(): void {
    this.store.dismissToast();
  }

  update(patch: Partial<UIState>): void {
    this.store.update(patch);
    this.sessions?.updateActiveView?.(patch);
  }

  private nextTranscriptId(): string {
    return this.store.nextTranscriptId();
  }

  /** Build one tab's conversation, task queue, and transcript stream. Its tasks run in the server. */
  private createTabRuntime(id: string, view: TabViewStore, file: SessionFile): TabRuntimeBundle {
    const viewDeps = {
      getState: () => view.runtimeState(),
      update: (patch: Partial<UIState>) => view.update(patch),
      addTranscript: (item: TranscriptItem) => view.addTranscript(item),
      nextTranscriptId: () => this.nextTranscriptId(),
      notice: (text: string, tone?: Tone) => view.notice(text, tone),
      error: (text: string) => view.error(text),
    };
    const stream = new TranscriptStream(viewDeps);
    const runtime = new AgentRuntime({
      ...viewDeps,
      config: () => this.config,
      redactor: () => this.redactor,
      stream: () => stream,
      enqueueInteraction: (interaction) => {
        this.dialogs.enqueueInteraction(interaction, id);
      },
      preferences: () => this.preferences,
      onTaskEvent: (event) => {
        if (event.type === 'task-start' || event.type === 'task-checkpoint') {
          void this.sessions.handleTaskCheckpoint(id, event.task);
        } else if (event.type === 'task-end') {
          void this.sessions.handleTaskEnd(id);
        }
      },
      backend: () => (this.daemonUi?.connected ? this.daemonUi : undefined),
      sessionId: () => id,
    });
    runtime.restore();
    if (
      file.ui?.contextWindow &&
      (!file.ui.modelId || file.ui.modelId === runtime.model?.id)
    ) {
      runtime.setContextWindowHint(file.ui.contextWindow);
    }
    if (file.context.turns.length > 0 || file.context.summary.trim()) {
      runtime.restoreContext(file.context);
    }
    const running = this.daemonUi?.activeRunFor(id);
    // After the tab is registered, follow the task this session left running.
    if (running) queueMicrotask(() => void runtime.reattach(running));
    return { runtime, stream };
  }

  private addTranscript(item: TranscriptItem): void {
    this.store.addTranscript(item);
  }

  notice(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.store.notice(text, tone);
  }

  finishCommand(command: string, start: number): void {
    this.store.finishCommand(command, start);
  }

  error(text: string): void {
    this.store.error(text);
  }

  /**
   * Load configuration and inventory, then connect to a task server: the
   * shared daemon when one runs and may be used, otherwise a private server
   * inside this process. `servers` comes from the CLI, which may start one.
   */
  async init(options: { resume?: string; daemon?: boolean; servers?: TaskServerSource } = {}): Promise<void> {
    try {
      // Session initialization replaces the transcript with the launch tab's
      // history, so startup notices must be replayed after it finishes.
      const startupNotices: Array<{ text: string; tone?: Tone }> = [];
      const services = await loadWorkspace({
        notice: (text, tone) => startupNotices.push({ text, ...(tone ? { tone } : {}) }),
      });

      const themeLoad = await loadCustomThemes();
      this.config = services.config;
      this.configFile = services.configFile;
      this.projectFile = services.projectFile;
      this.mcpConfig = services.mcpConfig;
      this.mcpStatus = undefined;
      this.warnings = [...services.warnings, ...themeLoad.warnings];
      this.projectHostNames = services.projectHostNames;
      this.shadowedHosts = services.shadowedHosts;
      this.hostConfigs = services.hostConfigs;
      this.groups = services.groups;
      this.privateKeys = services.privateKeys;
      this.redactor = services.redactor;
      const commandLoad = await loadCustomCommands({
        workspaceRoot: process.cwd(),
        redactor: this.redactor,
      });
      this.customCommands = commandLoad.commands;
      this.warnings.push(...commandLoad.warnings);
      try {
        this.loadedPackages = await loadInstalledPackages({ cwd: process.cwd() });
        this.warnings.push(...this.loadedPackages.warnings);
      } catch (error) {
        this.loadedPackages = {
          packages: [],
          warnings: [`could not load packages: ${(error as Error).message}`],
          declarations: [],
          files: { user: '', project: '' },
        };
        this.warnings.push(...this.loadedPackages.warnings);
      }
      this.inventory = new LocalHostInventory(this.hostConfigs, () => this.syncHosts());
      this.preferences = new UiPreferences(services.savedState, (message) =>
        this.notice(message, 'warn'),
      );
      if (options.servers) {
        this.servers = options.servers;
        const useShared = options.daemon !== false && this.config.daemon.use === 'auto';
        const server = await options.servers.connect(useShared, (text) =>
          startupNotices.push({ text, tone: 'warn' }),
        );
        await this.useServer(server);
        if (server.shared) {
          startupNotices.push({
            text: `Connected to the opsh daemon (pid ${server.client.registration.pid}). Tasks keep running after you quit; reopen a session to follow its task.`,
            tone: 'info',
          });
        }
      }

      const target = resolveTarget('all', this.hostConfigs);
      this.update({
        ready: true,
        hosts: this.orderedHosts(),
        groups: this.groups,
        themeId: this.preferences.theme,
        sidebarWidth: this.preferences.sidebarWidth,
        sidebarHidden: this.preferences.sidebarHidden,
        targetExpression: 'all',
        targetHosts: target.hosts.map((host) => host.name),
        targetLabel: targetCountLabel('all', target.hosts.length, this.hostConfigs.length),
        approvalMode: this.config.approval.profile,
        approvalLocked: this.config.approval.profile === 'plan',
        lastAuditPath: this.config.audit.path,
        workspaceRoot: process.cwd(),
      });
      await this.sessions.initialize(options.resume);
      for (const message of startupNotices) this.notice(message.text, message.tone);
      await this.promptHistory.load();
      this.update({
        modelId: this.runtime.model?.id ?? '',
        modelLabel: modelDisplay(this.runtime.model),
        effort: this.runtime.modelEffort,
        commandsRevision: this.state.commandsRevision + 1,
      });
      // The launch welcome already calls out a missing model. Other sessions
      // (resumed or cleared) need an explicit warning instead.
      if (!this.runtime.model && !this.state.showWelcome) {
        this.notice(
          'No model configured. Run /models to choose a provider and store an API key, or use /run for direct commands.',
          'warn',
        );
      }
      if (this.warnings.length) {
        for (const warning of this.warnings) {
          // The welcome panel and the short startup notice below already cover
          // a missing model; keep the long config-file warning out of the TUI.
          if (warning.startsWith('opsh: no AI models are configured')) continue;
          this.notice(warning, 'warn');
        }
      }
      this.models.warnAboutCatalog(services.catalogStatus);
      const keyStatus = modelKeySource(this.runtime.model);
      const keyEnv = modelApiKeyEnv(this.runtime.model);
      if (this.runtime.model && keyStatus === 'missing' && keyEnv) {
        this.notice(
          `No API key for model "${this.runtime.model.id}". Set ${keyEnv}, or choose the provider in /models to store a key.`,
          'warn',
        );
      }
      if (this.projectFile) this.notice(`Project config merged: ${this.projectFile}`, 'info');
      // The server connects eager hosts when this TUI starts watching them.
      this.updates.start(this.config.ui.checkForUpdates);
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
    const views = new Map(this.hostConnections().list().map((view) => [view.host.name, view]));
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

  /** Refresh the sidebar and report a host's new connection error once. */
  private hostStatusChanged(view?: HostView): void {
    this.syncHosts();
    if (!view) return;
    if (view.status === 'connecting') {
      // A fresh attempt may fail with the same message as the last one, so
      // let the status handler surface it again instead of suppressing it.
      for (const key of this.seenHostErrors) {
        if (key.startsWith(`${view.host.name}:`)) this.seenHostErrors.delete(key);
      }
    }
    if ((view.status === 'error' || view.status === 'auth-failed') && view.error) {
      const key = `${view.host.name}:${view.error}`;
      if (!this.seenHostErrors.has(key)) {
        this.seenHostErrors.add(key);
        this.error(`${view.host.name}: ${view.error}`);
      }
    }
  }

  /** The task server's view of the hosts, or the bare inventory while none is connected. */
  private hostConnections(): HostConnections {
    if (this.daemonUi?.connected) return this.daemonUi;
    const offline = async (): Promise<void> => {
      throw new Error('opsh: the task server is not available. Restart opsh.');
    };
    return {
      getHost: (name) => this.inventory.getHost(name),
      addHost: (host) => this.inventory.addHost(host),
      replaceHost: (name, host) => this.inventory.replaceHost(name, host),
      removeHost: (name) => this.inventory.removeHost(name),
      list: () => this.inventory.list(),
      status: () => 'disconnected',
      error: () => undefined,
      connect: offline,
      disconnect: offline,
      reconnect: offline,
    };
  }

  /** Send tasks and host actions to `server`, answering its prompts in this TUI. */
  private async useServer(server: TaskServer): Promise<void> {
    const controller = new DaemonController(server.client, {
      cwd: this.state.workspaceRoot || process.cwd(),
      local: this.inventory,
      requestApproval: (request, signal, sessionId) => this.dialogs.requestApproval(request, signal, sessionId),
      requestSecret: (title, label, host, signal) => this.dialogs.requestSecret(title, label, host, signal),
      notice: (text, tone) => this.notice(text, tone),
      onHostView: (view) => this.hostStatusChanged(view),
      onReconnecting: (reconnecting) => {
        // A private server is in this process, so only the daemon is worth reporting.
        if (server.shared && this.daemonUi === controller) {
          this.update({ serverStatus: reconnecting ? 'reconnecting' : 'daemon' });
        }
      },
      onDisconnect: () => void this.serverLost(),
    });
    try {
      await controller.initialize();
    } catch (error) {
      controller.close();
      await server.close();
      throw error;
    }
    this.server = server;
    this.daemonUi = controller;
    // A private server that replaces a lost daemon keeps the `lost` status.
    if (server.shared) this.update({ serverStatus: 'daemon' });
    else if (this.state.serverStatus !== 'lost') this.update({ serverStatus: 'private' });
    this.syncHosts();
  }

  /**
   * The shared daemon went away. Its tasks may still be running there; new
   * tasks go to a private server so this TUI stays usable.
   */
  private async serverLost(): Promise<void> {
    const lost = this.server;
    this.daemonUi = undefined;
    this.server = undefined;
    this.syncHosts();
    if (!lost?.shared || !this.servers) {
      this.update({ serverStatus: 'offline' });
      this.error('The task server stopped. Restart opsh.');
      return;
    }
    this.update({ serverStatus: 'lost' });
    try {
      await this.useServer(await this.servers.startPrivate());
      this.notice('Lost the connection to the opsh daemon. New tasks run in a private server in this process.', 'warn');
    } catch (error) {
      this.update({ serverStatus: 'offline' });
      this.error(`Lost the connection to the opsh daemon and could not start a private server: ${(error as Error).message}`);
    }
  }

  async runPrompt(raw: string): Promise<void> {
    const prompt = raw.trim();
    if (!prompt) return;
    if (prompt.startsWith('/')) {
      await this.handleSlash(prompt);
      return;
    }
    // Slash commands such as /help keep the welcome visible for orientation;
    // a real task means the operator is oriented enough.
    this.sessions.dismissWelcome();
    this.sessions.maybeTitle(prompt);
    return this.runtime.runPrompt(raw);
  }

  async runDirect(raw: string): Promise<void> {
    this.sessions.dismissWelcome();
    const command = directCommandTitle(raw);
    if (command && this.state.targetHosts.length > 0) {
      this.sessions.nameFromAction(command);
    }
    return this.runtime.runDirect(raw);
  }

  async runBtw(question: string): Promise<void> {
    let text = question.trim();
    if (!text) {
      try {
        text = await this.dialogs.requestText(
          '/btw',
          'Question',
          undefined,
          this.state.sessionId,
        );
      } catch {
        return;
      }
    }
    if (!text.trim()) return;
    await this.runtime.runBtw(text);
  }

  private copyTurnPrompt(turnId: string): void {
    const prompt = this.sessions.promptForTurn(turnId);
    if (prompt) this.copySelection(prompt);
  }

  selectSessionTab(id: string): void {
    if (id === this.state.sessionId) return;
    void this.sessions.resume(id);
  }

  selectSessionTabByIndex(index: number): void {
    const tab = this.state.sessionTabs[index];
    if (tab) this.selectSessionTab(tab.id);
  }

  cycleSessionTab(delta: number): void {
    const tabs = this.state.sessionTabs;
    if (tabs.length < 2) return;
    const current = tabs.findIndex((tab) => tab.id === this.state.sessionId);
    const next = (current + delta + tabs.length) % tabs.length;
    const tab = tabs[next];
    if (tab) this.selectSessionTab(tab.id);
  }

  setEffort(value: string): void {
    this.runtime.setEffort(value);
    this.sessions.scheduleSave();
  }

  requestApprovalMode(arg: string): void {
    this.runtime.requestApprovalMode(arg);
    this.sessions.scheduleSave();
  }

  cycleApprovalMode(): void {
    this.runtime.cycleApprovalMode();
    this.sessions.scheduleSave();
  }

  openMenu(kind: MenuKind, args?: MenuArgs, anchor?: { x: number; y: number }): void {
    if (this.state.menu?.kind === 'sessions') this.sessionShortcuts.clearDeleteArm();
    if (this.state.menu?.kind === 'runbook') this.runbookShortcuts.clearDeleteArm();
    if (kind === 'sessions') {
      void this.sessionShortcuts.openSessionsMenu();
      return;
    }
    if (kind === 'runbook') {
      void this.openRunbooksMenu();
      return;
    }
    if (kind === 'mcp') {
      void this.openMcpMenu();
      return;
    }
    if (kind === 'packages') {
      void this.openPackagesMenu();
      return;
    }
    if (kind === 'model') refreshModelCatalogIfStale();
    this.menu.open(kind, args, anchor);
  }

  private mcpChoices(): McpChoice[] {
    if (!this.mcpConfig && !this.mcpStatus) return [];
    if (this.mcpStatus) {
      return this.mcpStatus.servers.map((server) => ({
        name: server.name,
        source: server.source,
        transport: server.transport,
        enabled: server.enabled,
        state: server.state,
        toolCount: server.toolCount,
        tools: server.tools.map((tool) => ({ ...tool })),
        ...(server.description ? { description: server.description } : {}),
        ...(server.error ? { error: server.error } : {}),
      }));
    }
    if (!this.mcpConfig) return [];
    return this.mcpConfig.servers.map((server) => ({
      name: server.name,
      source: server.source,
      transport: server.transport,
      enabled: server.enabled,
      state: 'disconnected' as const,
      toolCount: 0,
      tools: server.readOnlyTools.map((name) => ({
        name,
        description: 'configured read-only allowlist',
        readOnly: true,
      })),
      ...(server.description ? { description: server.description } : {}),
    }));
  }

  private mcpIssues(): string[] {
    if (this.mcpStatus) {
      return [
        ...this.mcpStatus.problems.map(
          (problem) => `${problem.name} (${problem.source}): ${problem.error}`,
        ),
        ...this.mcpStatus.warnings,
      ];
    }
    if (!this.mcpConfig) return [];
    return formatMcpConfigIssues(this.mcpConfig);
  }

  private packageChoices(): PackageChoice[] {
    return this.loadedPackages.packages.map((pkg) => ({
      name: pkg.name,
      version: pkg.version,
      source: redactPackageSource(pkg.source),
      scope: pkg.scope,
      ...(pkg.description ? { description: pkg.description } : {}),
      resources: {
        skills: pkg.resources.skills.length,
        commands: pkg.resources.commands.length,
        runbooks: pkg.resources.runbooks.length,
        themes: pkg.resources.themes.length,
      },
    }));
  }

  private packageIssues(): string[] {
    return [...this.loadedPackages.warnings];
  }

  private async openPackagesMenu(): Promise<void> {
    const cwd = this.state.workspaceRoot || process.cwd();
    try {
      this.loadedPackages = await loadInstalledPackages({ cwd });
    } catch (error) {
      this.notice(`Could not load packages: ${(error as Error).message}`, 'warn');
    }
    this.menu.open('packages');
  }

  private async openMcpMenu(): Promise<void> {
    const cwd = this.state.workspaceRoot || process.cwd();
    try {
      this.mcpConfig = await loadMcpConfig({ cwd });
      if (this.server) {
        this.mcpStatus = await this.server.client.request('mcp.status', { cwd });
      } else {
        this.mcpStatus = undefined;
      }
    } catch (error) {
      this.notice(`Could not load MCP status: ${(error as Error).message}`, 'warn');
    }
    this.menu.open('mcp');
  }

  private runbookChoices(): RunbookChoice[] {
    return this.runbooks.map(runbookChoice);
  }

  private async openRunbooksMenu(): Promise<void> {
    try {
      const loaded = await loadRunbooks();
      this.runbooks = loaded.runbooks;
      for (const warning of loaded.warnings) this.notice(warning, 'warn');
      if (loaded.runbooks.length === 0) {
        this.notice(
          'No runbooks found. Add YAML files under ~/.config/opsh/runbooks/ or .opsh/runbooks/.',
          'warn',
        );
        return;
      }
      this.menu.open('runbook');
    } catch (error) {
      this.error(`Could not load runbooks: ${(error as Error).message}`);
    }
  }

  private async removeRunbook(id: string, name?: string): Promise<boolean> {
    const cwd = this.state.workspaceRoot || process.cwd();
    try {
      const removed = await deleteRunbook(id, cwd);
      const loaded = await loadRunbooks(cwd);
      this.runbooks = loaded.runbooks;
      for (const warning of loaded.warnings) this.notice(warning, 'warn');
      const still = loaded.runbooks.find((entry) => entry.id === id);
      const label = name ?? id;
      this.notice(
        still
          ? `Deleted ${removed.source} runbook "${label}" (${removed.path}); another runbook with this id is now active.`
          : `Deleted runbook "${label}" (${removed.path}).`,
        'info',
      );
      return true;
    } catch (error) {
      this.error(`Could not delete runbook: ${(error as Error).message}`);
      return false;
    }
  }

  private async runRunbook(id: string, rawVariables: string): Promise<boolean> {
    let runbook = this.runbooks.find((entry) => entry.id === id);
    try {
      runbook ??= await loadRunbook(id);
    } catch (error) {
      this.error((error as Error).message);
      return false;
    }
    let variables: Record<string, string>;
    try {
      variables = resolveVariables(runbook, parseVariableAssignments(rawVariables));
    } catch (error) {
      this.error((error as Error).message);
      return false;
    }
    let target;
    try {
      target = resolveInvocationTarget(this.hostConfigs, {
        expression: this.state.targetExpression,
        hosts: this.state.targetHosts,
      });
    } catch (error) {
      this.error((error as Error).message);
      return false;
    }
    let secretVariables: Record<string, string>;
    try {
      secretVariables = await resolveSecretVariables(runbook, {
        env: process.env,
        prompt: ({ name, description }) =>
          this.dialogs.requestSecret(
            `Secret ${name} for runbook ${oneLine(runbook.name)}`,
            `${name}${description ? ` (${description})` : ''}:`,
            runbook.id,
          ),
        authorizeCommand: async ({ name, description, command }) => {
          const display = formatSecretCommand(command);
          const decision = await this.dialogs.requestApproval({
            id: `runbook-secret-${runbook.id}-${name}`,
            kind: 'local-exec',
            title: 'Run local secret command?',
            detail: [
              `Runbook "${oneLine(runbook.name)}" needs secret variable "${name}"${
                description ? ` (${description})` : ''
              } from this local command:`,
              '',
              `$ ${display}`,
              '',
              'The command runs locally without a shell. Its output becomes the secret value and is not saved.',
            ].join('\n'),
            hosts: ['local'],
            risk: 'modifying',
            command: display,
          });
          return decision.approved;
        },
      });
    } catch (error) {
      this.error((error as Error).message);
      return false;
    }
    this.sessions.dismissWelcome();
    this.sessions.nameFromAction(runbook.name);
    void this.runtime.runRunbook(
      runbook,
      variables,
      secretVariables,
      target.expression,
      target.hosts.map((host) => host.name),
    );
    return true;
  }

  private async saveRunbookFromTurn(turnId: string): Promise<void> {
    const turn = this.sessions.turnFor(turnId);
    if (!turn) {
      this.error('That turn is no longer in this session.');
      return;
    }
    const draft = buildRunbookDraftFromTurn(turn);
    if (draft.steps.length === 0) {
      this.error('This turn has no successful remote commands to save as a runbook.');
      return;
    }
    this.pendingRunbookSave = { draft, suggestedId: suggestRunbookId(turn) };
    this.menu.open('runbook-save');
  }

  private async chooseRunbookSaveLocation(location: RunbookSaveLocation): Promise<void> {
    const initial = this.pendingRunbookSave;
    if (!initial) {
      this.error('No runbook draft is waiting to be saved.');
      return;
    }
    const cwd = this.state.workspaceRoot || process.cwd();
    try {
      let id = initial.suggestedId;
      for (;;) {
        id = await this.dialogs.requestText(
          'Save as runbook',
          'Runbook id',
          undefined,
          this.state.sessionId,
          id,
        );
        if (isRunbookId(id)) break;
        this.error('Runbook id must contain only letters, numbers, dot, underscore, or dash.');
      }
      const name = await this.dialogs.requestText(
        'Save as runbook',
        'Runbook name',
        undefined,
        this.state.sessionId,
        initial.draft.name,
      );
      const draft: RunbookDraft = { ...initial.draft, name };
      const file = runbookFilePath(location, id, cwd);
      const otherLocation: RunbookSaveLocation = location === 'project' ? 'user' : 'project';
      const other = runbookFilePath(otherLocation, id, cwd);
      const overwrite = await runbookPathExists(file);
      const otherExists = await runbookPathExists(other);
      let yaml = formatRunbookDraftYaml(draft);
      let note: string | undefined;
      let attempt = 0;
      for (;;) {
        const target = {
          location,
          id,
          path: file,
          overwrite,
          ...(otherExists ? { otherPath: other } : {}),
        };
        const decision = await this.dialogs.requestApproval({
          id: `runbook-save-${id}-${++attempt}`,
          kind: 'runbook-save',
          title: overwrite ? 'Overwrite runbook?' : 'Save runbook?',
          detail: formatRunbookDraftReview(draft, target, yaml, note),
          hosts: ['local'],
          command: yaml,
        });
        if (!decision.approved) return;
        const selected = decision.editedText ?? yaml;
        try {
          await saveRunbookYaml({
            location,
            id,
            yaml: selected,
            cwd,
            overwrite,
          });
          const loaded = await loadRunbooks(cwd);
          this.runbooks = loaded.runbooks;
          for (const warning of loaded.warnings) this.notice(warning, 'warn');
          this.notice(`Saved runbook "${id}" to ${file}.`, 'info');
          return;
        } catch (error) {
          yaml = selected;
          note = (error as Error).message;
        }
      }
    } catch (error) {
      if ((error as Error).message !== 'opsh: prompt cancelled') {
        this.error((error as Error).message);
      }
    } finally {
      this.pendingRunbookSave = undefined;
    }
  }

  backMenu(): void {
    this.sessionShortcuts.clearDeleteArm();
    if (this.state.menu?.kind === 'runbook') this.runbookShortcuts.clearDeleteArm();
    this.menu.back();
  }

  closeMenu(): void {
    this.sessionShortcuts.clearDeleteArm();
    if (this.state.menu?.kind === 'runbook') this.runbookShortcuts.clearDeleteArm();
    this.menu.close();
  }

  chooseMenuItem(): void {
    if (this.state.menu?.kind === 'sessions') this.sessionShortcuts.clearDeleteArm();
    if (this.state.menu?.kind === 'runbook') this.runbookShortcuts.clearDeleteArm();
    this.menu.choose();
  }

  /** Built-in and custom slash commands for the palette and prompt suggestions. */
  slashCommands(): readonly SlashCommand[] {
    return [
      ...PALETTE_COMMANDS.map((entry) => ({
        command: entry.command,
        description: entry.description,
      })),
      ...this.customCommands.map((entry) => ({
        command: `/${entry.name}`,
        description: entry.argumentHint
          ? `${entry.description} · ${entry.argumentHint}`
          : entry.description,
      })),
    ];
  }

  private async reloadCustomCommands(): Promise<string[]> {
    try {
      const loaded = await loadCustomCommands({
        workspaceRoot: this.state.workspaceRoot || process.cwd(),
        redactor: this.redactor,
      });
      this.customCommands = loaded.commands;
      this.update({ commandsRevision: this.state.commandsRevision + 1 });
      return loaded.warnings;
    } catch (error) {
      this.error(`Could not load custom commands: ${(error as Error).message}`);
      return [];
    }
  }

  private async reloadContextSources(): Promise<void> {
    const warnings = await this.reloadCustomCommands();
    const cwd = this.state.workspaceRoot || process.cwd();
    try {
      this.loadedPackages = await loadInstalledPackages({ cwd });
      warnings.push(...this.loadedPackages.warnings);
    } catch (error) {
      warnings.push(`could not reload packages: ${(error as Error).message}`);
    }
    try {
      const themeLoad = await loadCustomThemes();
      warnings.push(...themeLoad.warnings);
    } catch (error) {
      warnings.push(`could not reload themes: ${(error as Error).message}`);
    }
    try {
      this.mcpConfig = await loadMcpConfig({ cwd });
      if (this.server) {
        this.mcpStatus = await this.server.client.request('mcp.status', { cwd, reconnect: true });
      } else {
        this.mcpStatus = undefined;
      }
    } catch (error) {
      warnings.push(`could not reload MCP configuration: ${(error as Error).message}`);
      this.mcpStatus = undefined;
    }
    if (this.mcpConfig) warnings.push(...this.mcpIssues());
    await this.reporter.reloadContext(
      this.customCommands.length,
      warnings,
      this.mcpConfig?.servers.length ?? 0,
      this.loadedPackages.packages.length,
    );
  }

  async handleSlash(raw: string): Promise<void> {
    const trimmed = raw.trim();
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    const custom = match
      ? this.customCommands.find((entry) => entry.name === match[1])
      : undefined;
    if (custom) {
      const expanded = expandCustomCommand(custom, (match?.[2] ?? '').trim());
      if (!expanded) {
        this.error(`/${custom.name} produced an empty prompt. Add text after the command.`);
        return;
      }
      this.sessions.dismissWelcome();
      this.sessions.maybeTitle(expanded);
      await this.runtime.runPrompt(expanded);
      return;
    }
    await dispatchSlash(raw, {
      getSnapshot: this.getSnapshot,
      update: (patch) => this.update(patch),
      error: (text) => this.error(text),
      finishCommand: (command, start) => this.finishCommand(command, start),
      showStatus: () => this.reporter.showStatus(),
      showContext: () => this.reporter.showContext(),
      reloadContext: () => this.reloadContextSources(),
      showAudit: () => this.reporter.showAudit(),
      upgrade: () => this.updates.upgrade(),
      runBtw: (question) => this.runBtw(question),
      toggleSidebar: () => this.nav.toggleSidebar(),
      cancelTask: () => this.cancelTask(),
      clearSession: () => this.sessions.clear(),
      newSession: () => this.sessions.newSession(),
      forkSession: () => this.sessions.fork(),
      requestExit: () => this.requestExit(),
      openMenu: (kind) => this.openMenu(kind),
    });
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
    this.sessions.scheduleSave();
  }

  async selectModel(id: string): Promise<void> {
    await this.runtime.selectModel(id);
    this.sessions.scheduleSave();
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
    if (this.state.interaction?.type === 'approval') this.dialogs.respondApproval(false);
  }

  ctrlC(): void {
    if (this.state.input) this.nav.setInput('');
  }

  requestExit(): void {
    this.update({ exitRequested: true });
  }

  toggleSidebarTarget(host?: string): void {
    this.nav.toggleSidebarTarget(host);
    this.sessions.scheduleSave();
  }

  takePromptCursor(): 'start' | 'end' | undefined {
    const cursor = this.pendingPromptCursor;
    this.pendingPromptCursor = undefined;
    return cursor;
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

  // Host management --------------------------------------------------------------
  requestDeleteSession(id: string, title: string): void {
    const label = title.trim() || 'session';
    this.dialogs.enqueueInteraction({
      type: 'confirm',
      title: `Delete "${label}"?`,
      detail: 'This permanently deletes the saved session and its transcript.',
      action: 'delete-session',
      sessionId: id,
      sessionTitle: label,
    });
  }

  private async persistHosts(): Promise<void> {
    try {
      await saveHostsFile(userHosts(this.hostConfigs, this.projectHostNames, this.shadowedHosts), this.groups);
      await this.daemonUi?.refreshContext();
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
      this.sessions.scheduleSave();
      return;
    }
    try {
      const resolved = resolveTarget(this.state.targetExpression, this.hostConfigs);
      this.update({
        targetHosts: resolved.hosts.map((host) => host.name),
        targetLabel: targetCountLabel(resolved.expression, resolved.hosts.length, this.hostConfigs.length),
      });
      this.sessions.scheduleSave();
    } catch {
      this.update({
        targetExpression: 'all',
        targetHosts: this.hostConfigs.map((host) => host.name),
        targetLabel: targetCountLabel('all', this.hostConfigs.length, this.hostConfigs.length),
      });
      this.sessions.scheduleSave();
    }
  }

  async shutdown(): Promise<void> {
    this.updates.stop();
    const server = this.server;
    if (server?.shared) {
      // Detach first: tasks in the daemon keep running, and closed dialogs
      // must not reach it as denials.
      this.daemonUi?.close();
      this.dialogs.cancelAll();
    } else {
      // A private server stops with this TUI: cancel its tasks, then let it
      // stop their remote commands and flush its run journal while the final
      // events still reach the sessions.
      this.dialogs.cancelAll();
      this.runtime.cancel();
      await server?.close();
    }
    this.daemonUi = undefined;
    this.server = undefined;
    await this.sessions.saveOnShutdown();
    await this.preferences.flush();
    await this.promptHistory.flush();
    if (server?.shared) await server.close();
  }
}
