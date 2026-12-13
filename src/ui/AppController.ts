import type { HostConfig, OpshConfig } from '../config/types.js';
import { saveHostsFile } from '../config/loader.js';
import { rulesDir } from '../util/paths.js';
import { ConnectionManager } from '../ssh/manager.js';
import { Redactor } from '../safety/redaction.js';
import { ApprovalManager } from '../safety/approval.js';
import { InMemorySudo } from '../safety/sudo.js';
import { ToolExecutor } from '../tools/executor.js';
import { modelApiKeyEnv, modelDisplay, modelKeySource } from '../llm/registry.js';
import { refreshModelCatalogIfStale } from '../llm/catalogSource.js';
import { resolveTarget, targetCountLabel } from '../core/target.js';
import { SessionController, type TabRuntimeBundle } from './session/sessionController.js';
import type { TabViewStore } from './session/tabView.js';
import type { SessionFile } from '../agent/session.js';
import { type Tone } from './format.js';
import type { MenuArgs, MenuKind } from './menu/types.js';
import type { UIState } from './state.js';
import { UIStore } from './store.js';
import { InteractionController } from './interaction/interactionController.js';
import { dispatchSlash } from './input/commands.js';
import { PromptHistoryStore } from './input/promptHistory.js';
import { Reporter } from './reports.js';
import type { RunJournal } from '../tools/runs/journal.js';
import type { RunSupervisor } from '../tools/runs/supervisor.js';
import { TranscriptStream } from './transcript/transcriptStream.js';
import { HostController } from './hosts/hostController.js';
import { AgentRuntime } from './agentRuntime.js';
import { NavigationController } from './navigationController.js';
import { MenuController } from './menu/menuController.js';
import { ModelController } from './models/modelController.js';
import { UpdateController } from './updateController.js';
import { UiPreferences } from './preferences.js';
import { loadCustomThemes } from './theme.js';
import { createServices } from '../agent/services.js';
import { DaemonUnavailableError, findDaemon } from '../client/discovery.js';
import { DaemonController } from './remote/daemonController.js';
import type { HostConnections } from './remote/types.js';
import type { TargetRuntime } from '../core/targetRuntime.js';
import {
  loadRunbook,
  loadRunbooks,
  parseVariableAssignments,
  resolveInvocationTarget,
  resolveVariables,
  runbookChoice,
  type RunbookDocument,
} from '../agent/runbooks.js';
import type { RunbookChoice } from './menu/menu.js';
import type { HostFormValues } from './hosts/hostForm.js';
import type { TranscriptItem } from './transcript/types.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Approver,
  HostView,
} from '../core/types.js';
import type { SshSecretPrompts } from '../ssh/connection.js';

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

export class AppController implements Approver, SshSecretPrompts {
  private store = new UIStore();
  private preferences = new UiPreferences();
  private clipboard?: (text: string) => Promise<void>;
  /** Session row armed by the first Ctrl+D; a second press removes it. */
  private sessionDeleteArmed?: { id: string; at: number };
  private sessionDeleteArmTimer?: ReturnType<typeof setTimeout>;
  private promptHistory = new PromptHistoryStore((message) => this.notice(message, 'warn'));
  private pendingPromptCursor?: 'start' | 'end';
  private nav = new NavigationController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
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
  private hostsUi = new HostController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    hosts: () => this.hostConfigs,
    groups: () => this.groups,
    setGroups: (groups) => this.setGroups(groups),
    manager: () => this.hostConnections,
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
    setSessionAttention: (id, attention) => {
      this.sessions.setSessionAttention(id, attention);
    },
    sessionTitle: (id) => this.sessions.titleFor(id),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    deleteHost: (name) => this.hostsUi.deleteHost(name),
    deleteSession: (id, title) => this.sessions.remove(id, title),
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
    openReport: (title, body, subtitle) => this.openReport(title, body, subtitle),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    contextMessages: () => this.runtime.contextMessages(),
    contextView: () => this.runtime.contextView(),
    activeModel: () => this.runtime.model,
    config: () => this.config,
  });
  private updates = new UpdateController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    error: (text) => this.error(text),
  });
  private stream = new TranscriptStream({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    addTranscript: (item) => this.addTranscript(item),
    nextTranscriptId: () => this.nextTranscriptId(),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
  });
  /** Placeholder until the first tab is created; replaced by the active tab. */
  private runtime = new AgentRuntime({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    addTranscript: (item) => this.addTranscript(item),
    nextTranscriptId: () => this.nextTranscriptId(),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    config: () => this.config,
    targets: () => this.targets,
    executor: () => this.executor,
    approvals: () => this.approvals,
    redactor: () => this.redactor,
    stream: () => this.stream,
    enqueueInteraction: (interaction) => this.dialogs.enqueueInteraction(interaction),
    preferences: () => this.preferences,
  });
  private createExecutor!: (approvals: ApprovalManager) => ToolExecutor;
  private sessions = new SessionController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    addTranscript: (item) => this.addTranscript(item),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    nextTranscriptId: () => this.nextTranscriptId(),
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
    getState: () => this.state,
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    config: () => this.config,
    activeModel: () => this.runtime.model,
    selectModel: (id) => this.runtime.selectModel(id),
    requestSecret: (title, label, host, signal, footer) =>
      this.dialogs.requestSecret(title, label, host, signal, footer),
  });
  private menu = new MenuController({
    getState: () => this.state,
    update: (patch) => this.update(patch),
    notice: (text, tone) => this.notice(text, tone),
    error: (text) => this.error(text),
    models: () => this.models.choices(),
    removableModels: () => this.models.removable(),
    runbooks: () => this.runbookChoices(),
    runRunbook: (id, variables) => this.runRunbook(id, variables),
    providers: () => this.models.providers(),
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
    connectCommand: (arg) => this.connectCommand(arg),
    disconnectCommand: (arg) => this.disconnectCommand(arg),
    reconnectCommand: (arg) => this.reconnectCommand(arg),
    runDirect: (raw) => this.runDirect(raw),
    toggleTarget: (host) => this.toggleSidebarTarget(host),
    openHostForm: (mode, defaults, hosts) => this.openHostForm(mode, defaults, hosts),
    requestDeleteHost: (name, hosts) => this.requestDeleteHost(name, hosts),
    openGroupPrompt: (mode, originalName, hosts) => this.openGroupPrompt(mode, originalName, hosts),
    requestDeleteGroup: (name, hosts) => this.requestDeleteGroup(name, hosts),
    newSession: () => void this.newSession(),
    renameSession: (id, title) => void this.sessions.rename(id, title),
    copySessionId: (id) => this.copySelection(id),
    requestDeleteSession: (id, title) => this.requestDeleteSession(id, title),
    closeSessionTab: (id) => this.hideSessionTab(id),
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
  /** The pool the sidebar shows: the local manager, or the daemon's in daemon mode. */
  private hostConnections!: HostConnections;
  /** Set while this TUI runs tasks in the daemon. */
  private daemonUi?: DaemonController;
  private redactor!: Redactor;
  private approvals!: ApprovalManager;
  private sudo!: InMemorySudo;
  private executor!: ToolExecutor;
  private targets!: TargetRuntime;
  private runs!: RunSupervisor;
  private journal!: RunJournal;
  private hostConfigs: HostConfig[] = [];
  private groups: string[] = [];
  private runbooks: RunbookDocument[] = [];
  private privateKeys: string[] = [];
  private projectHostNames = new Set<string>();
  private seenHostErrors = new Set<string>();
  private cancelArmTimer?: ReturnType<typeof setTimeout>;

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
    this.sessions?.updateActiveView?.(patch);
  }

  private nextTranscriptId(): string {
    return this.store.nextTranscriptId();
  }

  /** Build one tab's isolated agent, transcript stream, approvals, and executor. */
  private createTabRuntime(id: string, view: TabViewStore, file: SessionFile): TabRuntimeBundle {
    const approver: Approver = {
      requestApproval: (request, signal) =>
        this.dialogs.requestApproval(request, signal, id),
    };
    const approvals = new ApprovalManager({
      config: this.config.approval,
      redactor: this.redactor,
      approver,
    });
    const executor = this.createExecutor(approvals);
    const stream = new TranscriptStream({
      getState: () => view.runtimeState(),
      update: (patch) => view.update(patch),
      addTranscript: (item) => view.addTranscript(item),
      nextTranscriptId: () => this.nextTranscriptId(),
      notice: (text, tone) => view.notice(text, tone),
      error: (text) => view.error(text),
    });
    const runtime = new AgentRuntime({
      getState: () => view.runtimeState(),
      update: (patch) => view.update(patch),
      addTranscript: (item) => view.addTranscript(item),
      nextTranscriptId: () => this.nextTranscriptId(),
      notice: (text, tone) => view.notice(text, tone),
      error: (text) => view.error(text),
      config: () => this.config,
      targets: () => this.targets,
      executor: () => executor,
      approvals: () => approvals,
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
      remote: () => (this.daemonUi?.connected ? this.daemonUi : undefined),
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

  async init(options: { resume?: string; daemon?: boolean } = {}): Promise<void> {
    try {
      // Session initialization replaces the transcript with the launch tab's
      // history, so startup notices must be replayed after it finishes.
      const startupNotices: Array<{ text: string; tone?: Tone }> = [];
      const services = await createServices({
        approver: this,
        prompts: this,
        promptSecret: (title, label, host, signal) => this.requestSecret(title, label, host, signal),
        notice: (text, tone) => startupNotices.push({ text, ...(tone ? { tone } : {}) }),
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
      this.targets = services.targets;
      this.runs = services.runs;
      this.journal = services.journal;
      this.createExecutor = services.createExecutor;
      this.preferences = new UiPreferences(services.savedState, (message) =>
        this.notice(message, 'warn'),
      );
      this.hostConnections = this.manager;
      this.manager.on('status', (view?: HostView) => {
        if (!this.daemonUi) this.hostStatusChanged(view);
      });
      this.manager.on('hosts', () => this.syncHosts());
      if (options.daemon !== false && this.config.daemon.use === 'auto') {
        await this.connectDaemon(startupNotices);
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
      this.updates.start(this.config.ui.checkForUpdates);
      // In daemon mode the daemon connects eager hosts when this TUI watches them.
      if (!this.daemonUi) {
        this.manager
          .connectAllEager()
          .catch((error) => this.error(`Eager connect: ${(error as Error).message}`));
      }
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
    const views = new Map(this.hostConnections.list().map((view) => [view.host.name, view]));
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

  /**
   * Use a running daemon for tasks and host connections. A daemon that cannot
   * be reached, or speaks another protocol, leaves this TUI in-process.
   */
  private async connectDaemon(notices: Array<{ text: string; tone?: Tone }>): Promise<void> {
    let client;
    try {
      client = await findDaemon('tui');
    } catch (error) {
      const message = error instanceof DaemonUnavailableError ? error.message : `opsh: daemon: ${(error as Error).message}`;
      notices.push({ text: `${message} Tasks run in this process.`, tone: 'warn' });
      return;
    }
    if (!client) return;
    const daemon = new DaemonController(client, {
      cwd: this.state.workspaceRoot || process.cwd(),
      local: this.manager,
      requestApproval: (request, signal, sessionId) => this.dialogs.requestApproval(request, signal, sessionId),
      requestSecret: (title, label, host, signal) => this.dialogs.requestSecret(title, label, host, signal),
      notice: (text, tone) => this.notice(text, tone),
      onHostView: (view) => this.hostStatusChanged(view),
      onDisconnect: () => this.daemonDisconnected(),
    });
    try {
      await daemon.initialize();
    } catch (error) {
      daemon.close();
      notices.push({ text: `opsh: daemon: ${(error as Error).message} Tasks run in this process.`, tone: 'warn' });
      return;
    }
    this.daemonUi = daemon;
    this.hostConnections = daemon;
    notices.push({
      text: `Connected to the opsh daemon (pid ${daemon.pid}). Tasks keep running after you quit; reopen a session to follow its task.`,
      tone: 'info',
    });
  }

  private daemonDisconnected(): void {
    if (!this.daemonUi) return;
    this.daemonUi = undefined;
    this.hostConnections = this.manager;
    this.syncHosts();
    this.notice('Lost the connection to the opsh daemon. New tasks run in this process.', 'warn');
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

  closeBtw(): void {
    this.runtime.cancelBtw();
  }

  copyBtw(): void {
    const answer = this.state.btw?.answer;
    if (answer?.trim()) this.copySelection(answer);
  }

  setBtwScroll(offset: number): void {
    const btw = this.state.btw;
    if (!btw) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if ((btw.scroll ?? 0) === scroll) return;
    this.update({ btw: { ...btw, scroll } });
  }

  scrollBtw(delta: number): void {
    const btw = this.state.btw;
    if (!btw) return;
    this.setBtwScroll((btw.scroll ?? 0) + delta);
  }

  showContext(): void {
    this.reporter.showContext();
  }

  openReport(title: string, body: string, subtitle?: string): void {
    this.update({
      report: {
        title,
        body,
        ...(subtitle ? { subtitle } : {}),
        scroll: 0,
      },
    });
  }

  closeReport(): void {
    this.update({ report: undefined });
  }

  copyReport(): void {
    const body = this.state.report?.body;
    if (body?.trim()) this.copySelection(body);
  }

  setReportScroll(offset: number): void {
    const report = this.state.report;
    if (!report) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if ((report.scroll ?? 0) === scroll) return;
    this.update({ report: { ...report, scroll } });
  }

  scrollReport(delta: number): void {
    const report = this.state.report;
    if (!report) return;
    this.setReportScroll((report.scroll ?? 0) + delta);
  }

  clearSession(): boolean {
    return this.sessions.clear();
  }

  newSession(): Promise<void> {
    return this.sessions.newSession();
  }

  forkSession(): Promise<boolean> {
    return this.sessions.fork();
  }

  private copyTurnPrompt(turnId: string): void {
    const prompt = this.sessions.promptForTurn(turnId);
    if (prompt) this.copySelection(prompt);
  }

  hideSessionTab(id: string): void {
    void this.sessions.hide(id);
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

  private async openSessionsMenu(): Promise<void> {
    this.clearSessionDeleteArm();
    const choices = await this.sessions.refreshChoices();
    if (!choices) return;
    this.menu.open('sessions');
  }

  /** Drop a pending delete arm and remove its red row highlight. */
  private clearSessionDeleteArm(): void {
    if (this.sessionDeleteArmTimer) {
      clearTimeout(this.sessionDeleteArmTimer);
      this.sessionDeleteArmTimer = undefined;
    }
    this.sessionDeleteArmed = undefined;
    const menu = this.state.menu;
    if (menu?.danger) this.update({ menu: { ...menu, danger: undefined } });
  }

  sessionDeleteShortcut(): void {
    const menu = this.state.menu;
    if (!menu || menu.kind !== 'sessions') return;
    const item = menu.items[menu.index];
    if (!item || !item.id.startsWith('session:')) {
      this.clearSessionDeleteArm();
      this.showToast('Select a saved session to delete.', 'warn', 2000);
      return;
    }
    const id = item.id.slice('session:'.length);
    const now = Date.now();
    if (
      this.sessionDeleteArmed?.id === id &&
      menu.danger === item.id &&
      now - this.sessionDeleteArmed.at <= 2000
    ) {
      this.clearSessionDeleteArm();
      void this.sessions.remove(id, item.label).then((removed) => {
        // Keep the picker open so several sessions can be deleted in a row.
        if (removed) this.menu.refresh();
        else this.showToast('Could not delete the session.', 'error', 3000);
      });
      return;
    }
    if (this.sessionDeleteArmTimer) clearTimeout(this.sessionDeleteArmTimer);
    this.sessionDeleteArmed = { id, at: now };
    // SearchableList matches item ids, which include the `session:` prefix.
    this.update({ menu: { ...menu, danger: item.id } });
    this.sessionDeleteArmTimer = setTimeout(() => {
      this.sessionDeleteArmTimer = undefined;
      this.sessionDeleteArmed = undefined;
      const current = this.state.menu;
      if (current?.kind === 'sessions' && current.danger === item.id) {
        this.update({ menu: { ...current, danger: undefined } });
      }
    }, 2000);
    this.sessionDeleteArmTimer.unref?.();
  }

  sessionRenameShortcut(): void {
    const menu = this.state.menu;
    if (!menu || menu.kind !== 'sessions') return;
    const item = menu.items[menu.index];
    if (!item || !item.id.startsWith('session:')) {
      this.clearSessionDeleteArm();
      this.showToast('Select a saved session to rename.', 'warn', 2000);
      return;
    }
    this.clearSessionDeleteArm();
    this.menu.push('rename-session', {
      sessionId: item.id.slice('session:'.length),
      sessionTitle: item.label,
      returnToParent: true,
    });
  }

  showStatus(): void {
    this.reporter.showStatus();
  }

  async upgrade(): Promise<void> {
    await this.updates.upgrade();
  }

  respondUpgrade(accepted: boolean): void {
    this.updates.respond(accepted);
  }

  dismissUpgrade(): void {
    this.updates.dismiss();
  }

  setUpgradeScroll(offset: number): void {
    const dialog = this.state.upgradeDialog;
    if (!dialog) return;
    const scroll = Math.max(0, Math.trunc(offset));
    if (scroll === dialog.scroll) return;
    this.update({ upgradeDialog: { ...dialog, scroll } });
  }

  scrollUpgrade(delta: number): void {
    const dialog = this.state.upgradeDialog;
    if (!dialog) return;
    this.setUpgradeScroll((dialog.scroll ?? 0) + delta);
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
    if (this.state.menu?.kind === 'sessions') this.clearSessionDeleteArm();
    if (kind === 'sessions') {
      void this.openSessionsMenu();
      return;
    }
    if (kind === 'runbook') {
      void this.openRunbooksMenu();
      return;
    }
    if (kind === 'model') refreshModelCatalogIfStale();
    this.menu.open(kind, args, anchor);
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
    this.sessions.dismissWelcome();
    this.sessions.nameFromAction(runbook.name);
    void this.runtime.runRunbook(
      runbook,
      variables,
      target.expression,
      target.hosts.map((host) => host.name),
    );
    return true;
  }

  backMenu(): void {
    this.clearSessionDeleteArm();
    this.menu.back();
  }

  closeMenu(): void {
    this.clearSessionDeleteArm();
    this.menu.close();
  }

  menuMove(delta: number): void {
    this.menu.move(delta);
  }

  menuPage(delta: number): void {
    this.menu.page(delta);
  }

  setMenuIndex(index: number): void {
    this.menu.setIndex(index);
  }

  toggleMenuItem(): void {
    this.menu.toggle();
  }

  chooseMenuItem(): void {
    if (this.state.menu?.kind === 'sessions') this.clearSessionDeleteArm();
    this.menu.choose();
  }

  setMenuInput(value: string): void {
    this.menu.setInput(value);
  }

  focusMenuInput(focused: boolean): void {
    this.menu.focusInput(focused);
  }

  switchMenuTab(tab: string): void {
    this.menu.switchTab(tab);
  }

  nextMenuTab(delta: number): void {
    this.menu.nextTab(delta);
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
    this.sessions.scheduleSave();
  }

  async selectModel(id: string): Promise<void> {
    await this.runtime.selectModel(id);
    this.sessions.scheduleSave();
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

  toggleSidebarTarget(host?: string): void {
    this.nav.toggleSidebarTarget(host);
    this.sessions.scheduleSave();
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

  setTextPromptValue(value: string): void {
    this.dialogs.setTextPromptValue(value);
  }

  submitTextPrompt(): void {
    this.dialogs.submitTextPrompt();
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

  hostFormFocus(index: number): void {
    this.dialogs.hostFormFocus(index);
  }

  hostFormCycleAuth(delta: number): boolean {
    return this.dialogs.hostFormCycleChoice(delta);
  }

  hostFormKeyPathMove(delta: number): boolean {
    return this.dialogs.hostFormKeyPathMove(delta);
  }

  hostFormSetValue(value: string): void {
    this.dialogs.hostFormSetValue(value);
  }

  hostFormChooseChoice(value: string): void {
    this.dialogs.hostFormChooseChoice(value);
  }

  // Host management --------------------------------------------------------------
  saveHostForm(mode: 'add' | 'edit', originalName: string | undefined, values: HostFormValues): void {
    this.hostsUi.saveHostForm(mode, originalName, values);
  }

  submitHostForm(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const values = interaction.values;
    this.cancelInteraction();
    this.saveHostForm(interaction.mode, interaction.originalName, values);
  }

  requestDeleteHost(name?: string, hosts = false): void {
    this.hostsUi.requestDeleteHost(name, hosts);
  }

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
    this.updates.stop();
    // Detach before cancelling: tasks in the daemon keep running, and closed
    // dialogs must not reach it as denials.
    this.daemonUi?.close();
    this.runtime.cancel();
    this.dialogs.cancelAll();
    // Stop commands and let their exit records land before the connections close.
    await this.runs?.drain();
    await this.journal?.flush();
    await this.sessions.saveOnShutdown();
    this.sudo?.clear();
    await this.preferences.flush();
    await this.promptHistory.flush();
    await this.manager?.shutdown();
  }

  configForDisplay(): { configFile: string; rulesDir: string } {
    return { configFile: this.configFile, rulesDir: rulesDir() };
  }
}
