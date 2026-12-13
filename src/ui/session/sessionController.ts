import type { HostConfig } from '../../config/types.js';
import type { ConversationContextSnapshot, ContextTurn } from '../../agent/context.js';
import { branchTurns, contextTurnFromTask, newTurnId } from '../../agent/context.js';
import { MAX_SESSION_TITLE_CHARS } from '../../agent/title.js';
import type { LlmModelConfig } from '../../llm/config.js';
import {
  DEFAULT_SESSION_TITLE,
  SessionStore,
  hasSessionContent,
  titleFromPrompt,
  type SessionFile,
  type SessionSummary,
  type SessionUi,
} from '../../agent/session.js';
import { resolveTarget, targetCountLabel } from '../../core/target.js';
import type { TaskRecord } from '../../core/types.js';
import { modelDisplay } from '../../llm/registry.js';
import type { Redactor } from '../../safety/redaction.js';
import type { Tone } from '../format.js';
import { buildSessionHistory } from './sessionHistory.js';
import { TabViewStore, type TabViewBridge, type TabViewState } from './tabView.js';
import type { SessionTabState, SessionTabTransition, UIState } from '../state.js';
import type { TranscriptStream } from '../transcript/transcriptStream.js';
import type { TranscriptItem } from '../transcript/types.js';

export interface SessionRuntime {
  readonly model?: LlmModelConfig;
  isBusy(): boolean;
  contextSnapshot(): ConversationContextSnapshot;
  /** Approximate token size of the current context, when available. */
  contextView?(): { estimatedTokens: number };
  restoreContext(snapshot: ConversationContextSnapshot): void;
  clearContext(): void;
  requestApprovalMode(mode: string): void;
  setEffort(value: string): void;
  cancel?(): void;
  /** Ask the active model for a short session title, when supported. */
  suggestTitle?(prompt: string, signal?: AbortSignal): Promise<string | undefined>;
}

export interface TabRuntimeBundle {
  runtime: SessionRuntime;
  stream: TranscriptStream;
}

/** One-line operator label for a turn/branch. */
function normalizeLabel(value: string): string | undefined {
  const clean = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return undefined;
  return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
}

/** The context visible in a tab: the active branch, not every sibling turn. */
function activeContext(context: ConversationContextSnapshot): ConversationContextSnapshot {
  return {
    summary: context.summary,
    turns: branchTurns(context.turns, context.leafId),
    ...(context.leafId ? { leafId: context.leafId } : {}),
  };
}

export interface SessionControllerDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  resetStreaming: () => void;
  redactor: () => Redactor;
  runtime: () => SessionRuntime;
  /** Automatic naming is optional; tests and embeddings may omit it. */
  autoTitle?: () => boolean;
  /** Called after a tab becomes active, so dialogs can follow the session. */
  onActivate?: (id: string) => void;
  /** Build an isolated runtime and transcript stream for one tab. */
  createTab?: (id: string, view: TabViewStore, file: SessionFile) => TabRuntimeBundle;
  /** Point the application at the active tab's runtime and stream. */
  setActiveRuntime?: (runtime: SessionRuntime, stream: TranscriptStream) => void;
  hostConfigs: () => HostConfig[];
  hiddenSessionIds: () => readonly string[];
  /** Ordered open tab ids saved by the last run. */
  openSessionIds?: () => readonly string[] | undefined;
  setOpenSessionIds?: (ids: readonly string[]) => void;
  /** Injection point for tests; defaults to the real sessions directory. */
  store?: SessionStore;
}

interface OpenTab extends TabRuntimeBundle {
  id: string;
  file: SessionFile;
  view: TabViewStore;
  /** A blank scratch tab that is not written to disk until it has content. */
  transient?: boolean;
  /** One title request is in flight for this tab. */
  titleInFlight?: boolean;
  titleAbort?: AbortController;
  /** The original redacted prompt used for retries while the tab is untitled. */
  titlePrompt?: string;
  /** A dialog for this session is waiting for the operator. */
  attention?: boolean;
}


/**
 * Owns the current session, its on-disk representation, save scheduling, and
 * resume/new/clear transitions. AppController wires it to the UI and runtime.
 */
export class SessionController {
  private readonly store: SessionStore;
  private tabs = new Map<string, OpenTab>();
  private order: string[] = [];
  private activeTab?: OpenTab;
  private session?: SessionFile;
  private sessionChoices: SessionSummary[] = [];
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saveWarningShown = false;
  private switching = false;
  /** /clear removed the current file; do not recreate it from an empty snapshot. */
  private discardEmpty = false;
  /** Used by unit tests that wire one shared runtime instead of per-tab bundles. */
  private readonly fallbackStream = {
    resetStreaming: () => this.deps.resetStreaming(),
  } as unknown as TranscriptStream;

  constructor(private readonly deps: SessionControllerDeps) {
    this.store = deps.store ?? new SessionStore();
  }

  /** Mirror direct UI changes into the active tab's own state. */
  updateActiveView(patch: Partial<UIState>): void {
    this.activeTab?.view.capturePatch(patch);
  }

  /** The active tab id, including while its task runs in the background. */
  activeId(): string | undefined {
    return this.activeTab?.id;
  }

  activeRuntime(): SessionRuntime | undefined {
    return this.activeTab?.runtime;
  }

  activeStream(): TranscriptStream | undefined {
    return this.activeTab?.stream;
  }

  /**
   * Mark the session whose dialog is waiting. This never changes the active
   * tab; a hidden session is only added back to the strip so its tab can blink.
   */
  setSessionAttention(id: string, attention: boolean): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (attention) {
      tab.attention = true;
      if (!this.order.includes(id)) this.order.push(id);
    } else {
      delete tab.attention;
    }
    const tabs = this.deps.getState().sessionTabs;
    if (tabs.some((entry) => entry.id === id)) {
      this.deps.update({
        sessionTabs: tabs.map((entry) => {
          if (entry.id !== id) return entry;
          if (attention) return { ...entry, attention: true };
          const rest = { ...entry };
          delete rest.attention;
          return rest;
        }),
      });
    } else if (attention) {
      this.deps.update({ sessionTabs: [...tabs, this.sessionTab(tab)] });
      void this.syncTabs();
    }
  }

  /** Current display title for a tab, used by the approval dialog. */
  titleFor(id: string): string | undefined {
    const tab = this.tabs.get(id);
    if (tab) return tab.file.meta.title;
    return this.deps.getState().sessionTabs.find((entry) => entry.id === id)?.title;
  }

  private bridge(id: string): TabViewBridge {
    return {
      getGlobalState: () => this.deps.getState(),
      updateGlobal: (patch) => this.deps.update(patch),
      addGlobalTranscript: (item) => this.deps.addTranscript(item),
      nextTranscriptId: () => this.deps.nextTranscriptId(),
      isActive: () => this.activeTab?.id === id,
      onTaskRunningChange: (running) => this.tabRunningChanged(id, running),
    };
  }

  private tabRunningChanged(id: string, running: boolean): void {
    const tabs = this.deps.getState().sessionTabs;
    if (!tabs.some((tab) => tab.id === id)) return;
    this.deps.update({
      sessionTabs: tabs.map((tab) => (tab.id === id ? { ...tab, running } : tab)),
    });
  }

  private adoptPending(file: SessionFile): void {
    const pending = file.pendingTurn;
    if (!pending) return;
    file.pendingTurn = undefined;
    const id = pending.id ?? newTurnId();
    // The task may have recorded its final turn just before the crash but not
    // cleared the checkpoint yet; do not add the same turn twice.
    if (file.context.turns.some((turn) => turn.id === id)) {
      file.context.leafId = id;
      return;
    }
    const parentId =
      pending.parentId ?? file.context.leafId ?? file.context.turns.at(-1)?.id ?? null;
    const interrupted = {
      ...pending,
      id,
      parentId,
      status: 'cancelled' as const,
      summary: pending.summary.trim() || 'Task interrupted before completion.',
    };
    file.context = {
      summary: file.context.summary,
      turns: [...file.context.turns, interrupted].slice(-100),
      leafId: id,
    };
  }

  private createTab(file: SessionFile, view?: TabViewState, transient = false): OpenTab {
    const existing = this.tabs.get(file.meta.id);
    if (existing) return existing;
    this.adoptPending(file);
    const id = file.meta.id;
    const viewStore = new TabViewStore(id, view ?? this.viewForFile(file), this.bridge(id));
    const bundle = this.deps.createTab?.(id, viewStore, file) ?? {
      runtime: this.deps.runtime(),
      stream: this.fallbackStream,
    };
    if (!this.deps.createTab) bundle.runtime.restoreContext(file.context);
    const tab: OpenTab = { id, ...bundle, file, view: viewStore, transient };
    this.tabs.set(id, tab);
    if (!this.order.includes(id)) this.order.push(id);
    const model = tab.runtime.model;
    const effort =
      file.ui?.effort !== undefined && file.ui.modelId === model?.id
        ? file.ui.effort
        : this.deps.getState().effort;
    tab.view.update({
      modelId: model?.id ?? this.deps.getState().modelId,
      modelLabel: model ? modelDisplay(model) : this.deps.getState().modelLabel,
      effort,
      contextTokens:
        file.ui?.contextTokens ?? tab.runtime.contextView?.().estimatedTokens ?? 0,
      contextWindow: model?.contextWindow ?? file.ui?.contextWindow ?? 0,
    });
    return tab;
  }

  /** Persist the visible tab order, excluding untouched transient scratch tabs. */
  private persistOpenTabs(): void {
    const ids = this.order.filter((id) => {
      const open = this.tabs.get(id);
      return open !== undefined && (!open.transient || hasSessionContent(open.file));
    });
    this.deps.setOpenSessionIds?.(ids);
  }

  private isBlankScratch(tab: OpenTab | undefined): boolean {
    return tab?.transient === true && !hasSessionContent(tab.file);
  }

  private activate(tab: OpenTab, transition?: SessionTabTransition): void {
    if (this.activeTab?.id === tab.id && !transition) return;
    if (this.activeTab) this.activeTab.view.captureFrom(this.deps.getState());
    if (!this.deps.createTab) tab.runtime.restoreContext(tab.file.context);
    this.activeTab = tab;
    this.session = tab.file;
    this.deps.setActiveRuntime?.(tab.runtime, tab.stream);
    this.deps.update({
      ...tab.view.snapshot(),
      sessionId: tab.id,
      focus: 'input',
      ...(transition ? { sessionTabTransition: transition } : {}),
    });
    this.deps.onActivate?.(tab.id);
  }

  private viewForFile(file: SessionFile): TabViewState {
    const state = this.deps.getState();
    const hosts = this.deps.hostConfigs();
    const ui = file.ui;
    const savedHosts = ui?.targetHosts ? new Set(ui.targetHosts) : undefined;
    let targetExpression = 'all';
    let targetHosts = hosts.map((host) => host.name);
    if (ui?.targetHosts && ui.targetHosts.length === 0) {
      // An intentionally empty target set makes the session local-only. Keep it
      // empty instead of falling back to every host after a restart.
      targetExpression = 'manual';
      targetHosts = [];
    } else if (savedHosts) {
      // Never let a restored or forked session widen its target set. Resolve
      // the expression for display, but keep only hosts that were saved.
      const existing = hosts
        .map((host) => host.name)
        .filter((name) => savedHosts.has(name));
      if (ui?.targetExpression && ui.targetExpression !== 'manual') {
        try {
          const resolved = resolveTarget(ui.targetExpression, hosts);
          const narrowed = resolved.hosts
            .map((host) => host.name)
            .filter((name) => savedHosts.has(name));
          if (narrowed.length > 0) {
            targetExpression =
              narrowed.length === resolved.hosts.length ? resolved.expression : 'manual';
            targetHosts = narrowed;
          } else {
            targetExpression = 'manual';
            targetHosts = existing;
          }
        } catch {
          targetExpression = 'manual';
          targetHosts = existing;
        }
      } else {
        targetExpression = 'manual';
        targetHosts = existing;
      }
    } else if (ui?.targetExpression) {
      try {
        const resolved = resolveTarget(ui.targetExpression, hosts);
        if (resolved.hosts.length > 0) {
          targetExpression = resolved.expression;
          targetHosts = resolved.hosts.map((host) => host.name);
        }
      } catch {
        // Older sessions without a saved host list keep the previous behavior.
      }
    }
    const branch = branchTurns(file.context.turns, file.context.leafId);
    const branchLabel = branch.at(-1)?.label;
    const history = buildSessionHistory(activeContext(file.context), () => this.deps.nextTranscriptId());
    const currentModelId =
      this.activeTab?.runtime.model?.id ?? this.deps.runtime()?.model?.id ?? state.modelId;
    const mode =
      state.approvalLocked
        ? state.approvalMode
        : ui?.approvalMode ?? state.approvalMode;
    const effort =
      ui?.effort !== undefined && ui.modelId === currentModelId ? ui.effort : state.effort;
    return {
      transcript: history.items,
      turns: history.turns,
      activeTurnId: undefined,
      taskRunning: false,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      contextTokens: ui?.contextTokens ?? 0,
      contextWindow: ui?.contextWindow ?? 0,
      targetExpression,
      targetHosts,
      targetLabel: targetCountLabel(targetExpression, targetHosts.length, hosts.length),
      branchLabel,
      approvalMode: mode,
      showWelcome: history.items.length === 0 && file.meta.title === DEFAULT_SESSION_TITLE,
      scrollBack: 0,
      modelId: state.modelId,
      modelLabel: state.modelLabel,
      effort,
    };
  }

  currentId(): string | undefined {
    return this.session?.meta.id;
  }

  choices(): readonly SessionSummary[] {
    return this.sessionChoices;
  }

  async initialize(resume?: string): Promise<void> {
    const saved = await this.store.list().catch(() => [] as SessionSummary[]);
    const savedIds = new Set(saved.map((session) => session.id));
    const configured = this.deps.openSessionIds?.();
    const openIds = configured
      ? configured.filter((id) => savedIds.has(id))
      : saved
          .map((session) => session.id)
          .filter((id) => !new Set(this.deps.hiddenSessionIds()).has(id));

    if (resume && resume !== 'latest') {
      const file = await this.store.load(resume);
      if (!file) throw new Error(`opsh: session "${resume}" was not found.`);
      if (!openIds.includes(resume)) openIds.push(resume);
      for (const id of openIds) {
        if (id === resume) continue;
        const other = await this.store.load(id);
        if (other) this.createTab(other);
      }
      const tab = this.createTab(file);
      this.order = openIds.filter((id) => this.tabs.has(id));
      this.activate(tab);
      await this.touchTab(tab);
      this.resumeNotice(tab);
      await this.syncTabs();
      return;
    }

    if (resume === 'latest') {
      const latest = await this.store.latest();
      if (!latest) {
        this.order = [];
        await this.startScratchSession({ showWelcome: true });
        await this.syncTabs();
        return;
      }
      if (!openIds.includes(latest.meta.id)) openIds.push(latest.meta.id);
      for (const id of openIds) {
        if (id === latest.meta.id) continue;
        const other = await this.store.load(id);
        if (other) this.createTab(other);
      }
      const tab = this.createTab(latest);
      this.order = openIds.filter((id) => this.tabs.has(id));
      this.activate(tab);
      await this.touchTab(tab);
      this.resumeNotice(tab);
      await this.syncTabs();
      return;
    }

    for (const id of openIds) {
      const file = await this.store.load(id);
      if (file) this.createTab(file);
    }
    this.order = openIds.filter((id) => this.tabs.has(id));
    // A normal launch starts in a fresh scratch tab. The restored tabs stay
    // visible in the row, but the previous active tab is not reselected.
    await this.startScratchSession({ showWelcome: true });
    await this.syncTabs();
  }

  private resumeNotice(tab: OpenTab): void {
    if (tab.view.snapshot().transcript.length === 0) return;
    const turns = branchTurns(tab.file.context.turns, tab.file.context.leafId).length;
    const older = tab.file.context.summary.trim() ? ' plus earlier context' : '';
    this.deps.notice(
      `Resumed "${tab.file.meta.title}"${turns > 0 ? ` (${turns} earlier turn${turns === 1 ? '' : 's'}${older})` : older ? ' (earlier context)' : ''}.`,
      'info',
    );
  }

  /**
   * The runtime keeps only the recent turns it sends to the model, but the
   * session file is the durable history. Merge the runtime snapshot into the
   * stored turns by id so older turns are not discarded after compaction.
   */
  private mergeContext(tab: OpenTab): void {
    const next = tab.runtime.contextSnapshot();
    const turns = [...tab.file.context.turns];
    const index = new Map<string, number>();
    const signature = (turn: (typeof turns)[number]): string =>
      `${turn.prompt}\u0000${turn.at}\u0000${turn.status}`;
    const bySignature = new Map<string, number>();
    turns.forEach((turn, position) => {
      if (turn.id) index.set(turn.id, position);
      else bySignature.set(signature(turn), position);
    });
    for (const turn of next.turns) {
      if (turn.id) {
        const position = index.get(turn.id);
        if (position === undefined) {
          index.set(turn.id, turns.length);
          turns.push(turn);
        } else {
          turns[position] = turn;
        }
        continue;
      }
      // Legacy/test snapshots may not have ids yet. Match by content and keep
      // the id already assigned to the stored turn so a second save cannot
      // append the same turn again.
      const position = bySignature.get(signature(turn));
      if (position === undefined) {
        bySignature.set(signature(turn), turns.length);
        turns.push(turn);
      } else {
        const stored = turns[position]!;
        turns[position] = { ...turn, id: stored.id, parentId: stored.parentId };
      }
    }
    const storedLeaf = tab.file.context.leafId;
    const leafId =
      next.leafId && turns.some((turn) => turn.id === next.leafId)
        ? next.leafId
        : storedLeaf && turns.some((turn) => turn.id === storedLeaf)
          ? storedLeaf
          : turns.at(-1)?.id;
    tab.file.context = {
      summary: next.summary,
      turns: turns.slice(-100),
      ...(leafId ? { leafId } : {}),
    };
  }

  private activeTurn(tab: OpenTab): ContextTurn | undefined {
    return branchTurns(tab.file.context.turns, tab.file.context.leafId).at(-1);
  }

  private updateBranchLabel(tab: OpenTab): void {
    tab.view.update({ branchLabel: this.activeTurn(tab)?.label });
  }

  /** Label of the active turn, for the /label field and tree picker. */
  currentLabel(): string | undefined {
    return this.activeTab ? this.activeTurn(this.activeTab)?.label : undefined;
  }

  /** Set or clear the label on the active turn. */
  async labelLeaf(value: string): Promise<boolean> {
    const tab = this.activeTab;
    if (!tab) return false;
    if (tab.runtime.isBusy()) {
      this.deps.error('Cannot label a branch while a task is running. Stop it first.');
      return false;
    }
    const turn = this.activeTurn(tab);
    if (!turn) {
      this.deps.error('This session has no turn to label.');
      return false;
    }
    const label = normalizeLabel(value);
    if (label === turn.label) return true;
    if (label) turn.label = label;
    else delete turn.label;
    // Keep the runtime copy in step so the next save cannot drop the label.
    tab.runtime.restoreContext({ ...tab.file.context, leafId: turn.id });
    tab.view.update({ branchLabel: label });
    await this.saveTab(tab, true);
    this.deps.notice(label ? `Labeled branch "${label}".` : 'Cleared the branch label.', 'info');
    return true;
  }

  /** Active leaf of the current session, or its newest turn. */
  leafId(): string | undefined {
    const context = this.activeTab?.file.context;
    return context?.leafId ?? context?.turns.at(-1)?.id;
  }

  /** All turns, including siblings, for the /tree picker. */
  treeTurns(): readonly ContextTurn[] {
    return this.activeTab?.file.context.turns ?? [];
  }

  /** Move the current tab to another turn without executing anything. */
  async switchLeaf(turnId: string): Promise<boolean> {
    const tab = this.activeTab;
    if (!tab) return false;
    if (tab.runtime.isBusy()) {
      this.deps.error('Cannot switch turns while a task is running. Stop it first.');
      return false;
    }
    const turn = tab.file.context.turns.find((entry) => entry.id === turnId);
    if (!turn) {
      this.deps.error('That turn is no longer in this session.');
      return false;
    }
    tab.runtime.restoreContext({ ...tab.file.context, leafId: turnId });
    tab.file.context.leafId = turnId;
    const history = buildSessionHistory(
      activeContext(tab.file.context),
      () => this.deps.nextTranscriptId(),
    );
    tab.view.update({
      transcript: history.items,
      turns: history.turns,
      activeTurnId: undefined,
      scrollBack: 0,
      showWelcome: false,
      branchLabel: turn.label,
    });
    await this.saveTab(tab, true);
    this.deps.notice(`Switched to ${titleFromPrompt(turn.label ?? turn.prompt, 60)}.`, 'info');
    return true;
  }

  /** Copy the active branch into a new session and open its tab. */
  async fork(): Promise<boolean> {
    const source = this.activeTab;
    if (!source) return false;
    if (source.runtime.isBusy()) {
      this.deps.error('Cannot fork while a task is running. Stop it first.');
      return false;
    }
    await this.saveTab(source, true);
    const branch = branchTurns(source.file.context.turns, source.file.context.leafId);
    if (branch.length === 0) {
      this.deps.error('There is nothing to fork yet.');
      return false;
    }
    const turns = branch.map((turn, index) => ({
      ...structuredClone(turn),
      parentId: index === 0 ? null : branch[index - 1]!.id,
      // A fork is a new approval scope; never carry an approved plan badge.
      ...(turn.planStatus ? { planStatus: 'stale' } : {}),
    }));
    const leafId = turns.at(-1)?.id;
    const label = turns.at(-1)?.label;
    const opened = await this.openDerived(
      label ? `${label} (fork)` : `${source.file.meta.title} (fork)`,
      {
        summary: source.file.context.summary,
        turns,
        ...(leafId ? { leafId } : {}),
      },
      source.file.ui,
    );
    if (opened) this.deps.notice('Forked the current branch into a new session.', 'info');
    return opened;
  }

  /** Copy the whole session, including sibling branches, into a new tab. */
  async clone(): Promise<boolean> {
    const source = this.activeTab;
    if (!source) return false;
    if (source.runtime.isBusy()) {
      this.deps.error('Cannot clone while a task is running. Stop it first.');
      return false;
    }
    await this.saveTab(source, true);
    const context = structuredClone(source.file.context);
    context.turns = context.turns.map((turn) => ({
      ...turn,
      ...(turn.planStatus ? { planStatus: 'stale' } : {}),
    }));
    const opened = await this.openDerived(
      `${source.file.meta.title} (clone)`,
      context,
      source.file.ui,
    );
    if (opened) this.deps.notice('Cloned the session into a new tab.', 'info');
    return opened;
  }

  private async openDerived(
    title: string,
    context: ConversationContextSnapshot,
    ui: SessionUi | undefined,
  ): Promise<boolean> {
    const active = this.activeTab;
    if (!active || this.switching) return false;
    this.switching = true;
    try {
      await this.saveTab(active, true);
      const file = this.store.create(title);
      file.meta.titleSource = 'manual';
      file.context = structuredClone(context);
      if (ui) file.ui = structuredClone(ui);
      const tab = this.createTab(file);
      tab.transient = false;
      this.activate(tab, this.openTransition(this.sessionTab(tab)));
      await this.store.save(file);
      await this.syncTabs();
      return true;
    } catch (error) {
      this.deps.error(`Could not create the session: ${(error as Error).message}`);
      return false;
    } finally {
      this.switching = false;
    }
  }

  async save(): Promise<boolean> {
    return this.activeTab ? this.saveTab(this.activeTab) : true;
  }

  private async saveTab(tab: OpenTab, quiet = false): Promise<boolean> {
    if (tab.id === this.activeTab?.id) tab.view.captureFrom(this.deps.getState());
    this.mergeContext(tab);
    this.updateBranchLabel(tab);
    tab.file.ui = this.sessionUiFor(tab.view.snapshot());
    if (tab.transient && !hasSessionContent(tab.file)) return true;
    if (this.discardEmpty && tab.id === this.activeTab?.id && !hasSessionContent(tab.file)) {
      return true;
    }
    try {
      await this.store.save(tab.file);
      tab.transient = false;
      if (tab.id === this.activeTab?.id) {
        this.discardEmpty = false;
        this.saveWarningShown = false;
      }
      await this.syncTabs();
      return true;
    } catch (error) {
      if (!quiet && !this.saveWarningShown) {
        this.saveWarningShown = true;
        const text = `Could not save session: ${(error as Error).message}`;
        if (tab.id === this.activeTab?.id) this.deps.notice(text, 'warn');
        else tab.view.notice(text, 'warn');
      }
      return false;
    }
  }

  scheduleSave(): void {
    if (!this.deps.getState().ready) return;
    const id = this.activeTab?.id;
    if (!id) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    const timer = setTimeout(() => {
      this.saveTimer = undefined;
      if (this.activeTab?.id !== id) return;
      void this.save();
    }, 400);
    timer.unref?.();
    this.saveTimer = timer;
  }

  /**
   * Ask the active model to name an untitled tab. This runs alongside the
   * first run; the tab stays `New session` until a usable title arrives.
   */
  maybeTitle(prompt: string): void {
    const tab = this.activeTab;
    if (!tab || tab.titleInFlight) return;
    if (this.deps.autoTitle?.() === false) return;
    if (tab.file.meta.title !== DEFAULT_SESSION_TITLE || tab.file.meta.titleSource === 'manual') return;
    const suggest = tab.runtime.suggestTitle;
    if (!suggest) return;

    const expectedTitle = tab.file.meta.title;
    const controller = new AbortController();
    tab.titleInFlight = true;
    tab.titleAbort = controller;
    const firstTurn = branchTurns(tab.file.context.turns, tab.file.context.leafId)[0]?.prompt.trim();
    const titlePrompt =
      tab.titlePrompt ?? this.deps.redactor().redact(firstTurn || prompt);
    tab.titlePrompt = titlePrompt;
    const runtime = tab.runtime;
    let request: Promise<string | undefined>;
    try {
      request = suggest.call(runtime, titlePrompt, controller.signal);
    } catch {
      tab.titleInFlight = false;
      tab.titleAbort = undefined;
      return;
    }
    void request
      .then((title) => {
        if (title) this.applyGeneratedTitle(tab.id, expectedTitle, title);
      })
      .catch(() => {})
      .finally(() => {
        tab.titleInFlight = false;
        if (tab.titleAbort === controller) tab.titleAbort = undefined;
      });
  }

  /**
   * Name an untitled tab from the first meaningful local action, without a
   * model request. `/run` and `/runbooks` use this so a tab that has already
   * executed something does not stay `New session`.
   */
  nameFromAction(text: string): boolean {
    const tab = this.activeTab;
    if (!tab || tab.titleInFlight) return false;
    if (this.deps.autoTitle?.() === false) return false;
    if (tab.file.meta.title !== DEFAULT_SESSION_TITLE || tab.file.meta.titleSource === 'manual') {
      return false;
    }
    const title = titleFromPrompt(this.deps.redactor().redact(text), MAX_SESSION_TITLE_CHARS);
    if (!title || title === DEFAULT_SESSION_TITLE) return false;
    this.applyAutoTitle(tab, title);
    return true;
  }

  /** Apply a generated title unless the operator renamed the session first. */
  private applyGeneratedTitle(id: string, expectedTitle: string, raw: string): void {
    const tab = this.tabs.get(id);
    if (!tab || tab.file.meta.titleSource === 'manual') return;
    if (tab.file.meta.title !== expectedTitle || tab.file.meta.title !== DEFAULT_SESSION_TITLE) return;
    const title = titleFromPrompt(this.deps.redactor().redact(raw), MAX_SESSION_TITLE_CHARS);
    if (!title || title === DEFAULT_SESSION_TITLE) return;
    this.applyAutoTitle(tab, title);
  }

  private applyAutoTitle(tab: OpenTab, title: string): void {
    tab.file.meta.title = title;
    tab.file.meta.titleSource = 'auto';
    const tabs = this.deps.getState().sessionTabs;
    if (tabs.some((entry) => entry.id === tab.id)) {
      this.deps.update({
        sessionTabs: tabs.map((entry) => (entry.id === tab.id ? { ...entry, title } : entry)),
      });
    }
    void this.saveTab(tab, true);
  }

  private abortTitle(tab: OpenTab): void {
    tab.titleAbort?.abort();
    tab.titleAbort = undefined;
    tab.titleInFlight = false;
  }

  async newSession(): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    try {
      const previous = this.activeTab;
      if (previous && !previous.runtime.isBusy() && this.isBlankScratch(previous)) {
        await this.replaceBlankSession('new');
        return;
      }
      if (previous) await this.saveTab(previous, true);
      const to = await this.startScratchSession();
      await this.syncTabs(this.openTransition(to));
      this.deps.notice('Started a new session.', 'info');
    } finally {
      this.switching = false;
    }
  }

  /** Build a one-shot close animation for a tab that is leaving. */
  private closeTransition(
    tab: SessionTabState,
    index: number,
    active: boolean,
  ): SessionTabTransition {
    return {
      seq: (this.deps.getState().sessionTabTransition?.seq ?? 0) + 1,
      kind: 'close',
      tab,
      index,
      active,
    };
  }

  /** Build a one-shot slide-in for a tab that just appeared. */
  private openTransition(tab: SessionTabState, active = true): SessionTabTransition {
    return {
      seq: (this.deps.getState().sessionTabTransition?.seq ?? 0) + 1,
      kind: 'open',
      tab,
      active,
    };
  }

  private sessionTab(tab: OpenTab): SessionTabState {
    return {
      id: tab.id,
      title: tab.file.meta.title,
      ...(tab.view.snapshot().taskRunning ? { running: true } : {}),
      ...(tab.attention ? { attention: true } : {}),
    };
  }

  /** Delete the current blank scratch session and open a fresh one. */
  private async replaceBlankSession(action: 'close' | 'new'): Promise<boolean> {
    const old = this.activeTab;
    if (!old) return false;
    const from = { id: old.id, title: old.file.meta.title };
    const single = this.deps.getState().sessionTabs.length <= 1;
    await this.deleteTab(old, true);
    const to = await this.startScratchSession(single ? { transition: { action, from } } : {});
    await this.syncTabs(single ? undefined : this.openTransition(to));
    return true;
  }

  private async deleteTab(tab: OpenTab, removeFile: boolean): Promise<void> {
    this.abortTitle(tab);
    if (this.activeTab?.id === tab.id) {
      this.activeTab = undefined;
      this.session = undefined;
    }
    this.tabs.delete(tab.id);
    this.order = this.order.filter((id) => id !== tab.id);
    this.sessionChoices = this.sessionChoices.filter((session) => session.id !== tab.id);
    if (removeFile) await this.store.remove(tab.id);
  }

  /** Switch to a fresh scratch session and reset the visible UI state. */
  private async startScratchSession(
    options: {
      transition?: { action: 'close' | 'new'; from: SessionTabState };
      transient?: boolean;
      /** Show the launch welcome panel; explicit new tabs leave it hidden. */
      showWelcome?: boolean;
    } = {},
  ): Promise<SessionTabState> {
    const view = this.scratchView(options.showWelcome ?? false);
    const file = this.store.create();
    file.ui = this.sessionUiFor(view);
    const tab = this.createTab(file, view, options.transient ?? true);
    const to = { id: tab.id, title: file.meta.title };
    const transition = options.transition;
    const replacement = transition
      ? {
          seq: (this.deps.getState().sessionTabTransition?.seq ?? 0) + 1,
          kind: 'replace' as const,
          action: transition.action,
          from: transition.from,
          to,
        }
      : undefined;
    this.activate(tab, replacement);
    this.discardEmpty = false;
    if (!(options.transient ?? true)) {
      try {
        // A + tab is durable before its first prompt; a launch scratch is not.
        await this.store.save(file);
      } catch (error) {
        this.deps.notice(`Could not save new session: ${(error as Error).message}`, 'warn');
      }
    }
    return to;
  }

  private scratchView(showWelcome = false): TabViewState {
    const current = this.activeTab?.view.snapshot();
    const state = this.deps.getState();
    return {
      transcript: [],
      turns: {},
      activeTurnId: undefined,
      taskRunning: false,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      contextTokens: 0,
      contextWindow: current?.contextWindow ?? 0,
      targetExpression: current?.targetExpression ?? state.targetExpression,
      targetHosts: current ? [...current.targetHosts] : [...state.targetHosts],
      targetLabel: current?.targetLabel ?? state.targetLabel,
      branchLabel: undefined,
      approvalMode: current?.approvalMode ?? state.approvalMode,
      showWelcome,
      scrollBack: 0,
      modelId: current?.modelId ?? state.modelId,
      modelLabel: current?.modelLabel ?? state.modelLabel,
      effort: current?.effort ?? state.effort,
    };
  }

  async resume(id: string): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    try {
      if (this.activeTab?.id === id) {
        this.deps.notice('That session is already open.', 'info');
        return;
      }
      const wasOpen = this.deps.getState().sessionTabs.some((tab) => tab.id === id);
      const existing = this.tabs.get(id);
      const opened = existing === undefined;
      const file = existing?.file ?? (await this.store.load(id));
      if (!file) {
        this.deps.error(`Session "${id}" was not found.`);
        return;
      }
      const previous = this.activeTab;
      if (previous && previous.id !== id) {
        if (!previous.runtime.isBusy() && this.isBlankScratch(previous)) {
          await this.deleteTab(previous, true);
        } else {
          await this.saveTab(previous, true);
        }
      }
      const target = this.tabs.get(id) ?? this.createTab(file);
      if (!this.order.includes(id)) this.order.push(id);
      this.activate(target);
      await this.touchTab(target);
      if (opened) this.resumeNotice(target);
      await this.syncTabs(
        wasOpen ? undefined : this.openTransition(this.sessionTab(target)),
      );
    } finally {
      this.switching = false;
    }
  }

  /** Load the saved list and include the current session if it is not on disk yet. */
  async refreshChoices(): Promise<readonly SessionSummary[] | undefined> {
    if (this.activeTab) await this.saveTab(this.activeTab, true);
    let sessions: SessionSummary[];
    try {
      sessions = await this.store.list();
    } catch {
      sessions = [];
    }
    const current = this.currentSummary();
    if (current && !sessions.some((session) => session.id === current.id)) {
      sessions.unshift(current);
    }
    this.sessionChoices = sessions;
    await this.syncTabs();
    return this.sessionChoices;
  }

  /** Hide the launch welcome once the session has a real task. */
  dismissWelcome(): void {
    if (!this.deps.getState().showWelcome) return;
    this.activeTab?.view.update({ showWelcome: false });
    this.deps.update({ showWelcome: false });
  }

  clear(): boolean {
    const tab = this.activeTab;
    if (!tab) {
      this.deps.resetStreaming();
      this.deps.update({
        transcript: [],
        turns: {},
        activeTurnId: undefined,
        scrollBack: 0,
        showWelcome: false,
        focus: 'input',
      });
      return true;
    }
    if (tab.runtime.isBusy()) {
      this.deps.error('Cannot clear while a task is running. Stop it with /stop or Esc twice.');
      return false;
    }
    tab.runtime.clearContext();
    tab.stream.resetStreaming();
    this.abortTitle(tab);
    void this.store.remove(tab.id);
    this.discardEmpty = true;
    tab.transient = true;
    tab.file.context = { summary: '', turns: [] };
    tab.file.meta.title = DEFAULT_SESSION_TITLE;
    delete tab.file.meta.titleSource;
    delete tab.titlePrompt;
    const id = tab.id;
    const title = DEFAULT_SESSION_TITLE;
    const tabs = this.deps.getState().sessionTabs.map((entry) =>
      entry.id === id ? { ...entry, title } : entry,
    );
    if (!tabs.some((entry) => entry.id === id)) tabs.push({ id, title });
    tab.view.update({
      transcript: [],
      turns: {},
      activeTurnId: undefined,
      taskRunning: false,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      contextTokens: 0,
      showWelcome: false,
      scrollBack: 0,
    });
    tab.file.ui = this.sessionUiFor(tab.view.snapshot());
    this.deps.update({ sessionId: id, sessionTabs: tabs, focus: 'input' });
    void this.syncTabs();
    return true;
  }

  /** Close a tab. Sessions with content are kept; blank ones are deleted. */
  async hide(id: string): Promise<boolean> {
    if (this.switching) return false;
    if (this.activeTab?.id === id) return this.hideCurrent();
    const tabs = this.deps.getState().sessionTabs;
    const index = tabs.findIndex((tab) => tab.id === id);
    const closing = index >= 0 ? tabs[index] : undefined;
    const transition = closing ? this.closeTransition(closing, index, false) : undefined;
    const open = this.tabs.get(id);
    const file = open?.file ?? (await this.store.load(id));
    const running = open?.runtime.isBusy() === true || open?.view.snapshot().taskRunning === true;
    const blank = open ? this.isBlankScratch(open) : !file;
    this.order = this.order.filter((tabId) => tabId !== id);
    if (!running && blank) {
      await this.store.remove(id);
      if (open) {
        this.abortTitle(open);
        this.tabs.delete(id);
      }
      this.sessionChoices = this.sessionChoices.filter((session) => session.id !== id);
    } else if (open) {
      await this.saveTab(open, true);
      if (!running) {
        this.abortTitle(open);
        this.tabs.delete(id);
      }
    }
    await this.syncTabs(transition);
    return true;
  }

  private async nextFile(excludeId: string): Promise<SessionFile | undefined> {
    const tabs = this.deps.getState().sessionTabs;
    const index = tabs.findIndex((tab) => tab.id === excludeId);
    const candidates = [
      ...tabs.slice(index + 1),
      ...tabs.slice(0, Math.max(0, index)).reverse(),
    ].filter((tab) => tab.id !== excludeId);
    for (const tab of candidates) {
      const open = this.tabs.get(tab.id);
      if (open) return open.file;
      const file = await this.store.load(tab.id);
      if (file) return file;
    }
    return undefined;
  }

  private async hideCurrent(): Promise<boolean> {
    if (this.switching) return false;
    this.switching = true;
    try {
      const old = this.activeTab;
      if (!old) return false;
      const tabs = this.deps.getState().sessionTabs;
      const index = tabs.findIndex((tab) => tab.id === old.id);
      const closing = index >= 0 ? tabs[index] : undefined;
      const transition = closing ? this.closeTransition(closing, index, true) : undefined;
      const running = old.runtime.isBusy();
      const blank = !running && this.isBlankScratch(old);
      const next = await this.nextFile(old.id);

      if (blank && !next) return this.replaceBlankSession('close');

      if (blank) {
        await this.deleteTab(old, true);
      } else {
        await this.saveTab(old, true);
        this.order = this.order.filter((tabId) => tabId !== old.id);
        if (!running) {
          this.abortTitle(old);
          this.tabs.delete(old.id);
        }
      }

      if (next) {
        const target = this.tabs.get(next.meta.id) ?? this.createTab(next);
        this.activate(target);
        await this.touchTab(target);
        await this.syncTabs(transition);
      } else {
        const from = closing ?? { id: old.id, title: old.file.meta.title };
        await this.startScratchSession({ transition: { action: 'close', from } });
        await this.syncTabs();
      }
      return true;
    } finally {
      this.switching = false;
    }
  }

  async rename(id: string, title: string): Promise<boolean> {
    const name = titleFromPrompt(this.deps.redactor().redact(title));
    if (!name) return false;
    this.sessionChoices = this.sessionChoices.map((session) =>
      session.id === id ? { ...session, title: name } : session,
    );
    const tab = this.tabs.get(id);
    if (tab) {
      this.abortTitle(tab);
      delete tab.titlePrompt;
      tab.file.meta.title = name;
      tab.file.meta.titleSource = 'manual';
      // An explicit rename is intent to keep the session even when the tab was
      // an otherwise transient scratch tab.
      tab.transient = false;
      tab.view.update({ showWelcome: false });
      return this.saveTab(tab, true);
    }
    const file = await this.store.load(id);
    if (!file) return false;
    file.meta.title = name;
    file.meta.titleSource = 'manual';
    try {
      await this.store.save(file);
    } catch {
      return false;
    }
    await this.syncTabs();
    return true;
  }

  async remove(id: string, title?: string): Promise<boolean> {
    if (this.switching) return false;
    if (this.activeTab?.id === id) return this.removeCurrent();
    const open = this.tabs.get(id);
    if (open?.runtime.isBusy()) {
      this.deps.error('Cannot delete a session while its task is running. Stop it first.');
      return false;
    }
    const removed = await this.store.remove(id);
    if (!removed) {
      this.deps.error(`Session "${title || id}" was not found.`);
      return false;
    }
    if (open) {
      this.abortTitle(open);
      this.tabs.delete(id);
      this.order = this.order.filter((tabId) => tabId !== id);
    }
    this.sessionChoices = this.sessionChoices.filter((session) => session.id !== id);
    await this.syncTabs();
    return true;
  }

  private async removeCurrent(): Promise<boolean> {
    const old = this.activeTab;
    if (!old) return false;
    if (old.runtime.isBusy()) {
      this.deps.error('Cannot delete the current session while a task is running. Stop it first.');
      return false;
    }
    const next = await this.nextFile(old.id);
    await this.deleteTab(old, true);
    this.sessionChoices = this.sessionChoices.filter((session) => session.id !== old.id);
    if (next) {
      const target = this.tabs.get(next.meta.id) ?? this.createTab(next);
      this.activate(target);
      await this.touchTab(target);
      await this.syncTabs();
    } else {
      const to = await this.startScratchSession();
      await this.syncTabs(this.openTransition(to));
    }
    return true;
  }

  /** Mark a tab as the most recently used without changing its content. */
  private async touchTab(tab: OpenTab): Promise<void> {
    if (tab.id === this.activeTab?.id) tab.view.captureFrom(this.deps.getState());
    if (!tab.runtime.isBusy()) this.mergeContext(tab);
    this.updateBranchLabel(tab);
    tab.file.ui = this.sessionUiFor(tab.view.snapshot());
    if (tab.transient && !hasSessionContent(tab.file)) return;
    try {
      await this.store.save(tab.file);
      tab.transient = false;
    } catch {
      // Best effort: switching still works even if the timestamp cannot be updated.
    }
  }

  async saveOnShutdown(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    for (const tab of this.tabs.values()) {
      this.abortTitle(tab);
      tab.runtime.cancel?.();
    }
    await Promise.all([...this.tabs.values()].map((tab) => this.saveTab(tab, true)));
    this.persistOpenTabs();
    await this.store.flush();
  }

  /** Save a background tab when its task finishes. */
  async handleTaskEnd(id: string): Promise<void> {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.file.pendingTurn = undefined;
    await this.saveTab(tab, true);
  }

  /** Persist the running task after task start and each tool result. */
  async handleTaskCheckpoint(id: string, task: TaskRecord): Promise<void> {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.file.pendingTurn = contextTurnFromTask(task, this.deps.redactor(), task.mode);
    tab.file.ui = this.sessionUiFor(tab.view.snapshot());
    if (tab.transient) {
      tab.transient = false;
      this.persistOpenTabs();
    }
    try {
      await this.store.save(tab.file);
    } catch {
      // Checkpointing is best effort; the task-end save still runs.
    }
  }

  private async syncTabs(transition?: SessionTabTransition): Promise<void> {
    let sessions: SessionSummary[];
    try {
      sessions = await this.store.list();
    } catch {
      sessions = [];
    }
    const savedById = new Map(sessions.map((session) => [session.id, session]));
    this.order = this.order.filter((id) => this.tabs.has(id));
    const tabs: SessionTabState[] = [];
    for (const id of this.order) {
      const open = this.tabs.get(id);
      if (!open) continue;
      tabs.push({
        id,
        title: savedById.get(id)?.title ?? open.file.meta.title,
        ...(open.view.snapshot().taskRunning ? { running: true } : {}),
        ...(open.attention ? { attention: true } : {}),
      });
    }
    const current = this.activeTab;
    if (current) {
      const index = tabs.findIndex((tab) => tab.id === current.id);
      const next = this.sessionTab(current);
      if (index >= 0) tabs[index] = next;
      else {
        tabs.push(next);
        this.order.push(current.id);
      }
    }
    this.deps.update({
      sessionId: current?.id,
      sessionTabs: tabs,
      ...(transition ? { sessionTabTransition: transition } : {}),
    });
    this.persistOpenTabs();
  }

  private currentSummary(): SessionSummary | undefined {
    const tab = this.activeTab;
    if (!tab || !hasSessionContent(tab.file)) return undefined;
    return { ...tab.file.meta, turns: branchTurns(tab.file.context.turns, tab.file.context.leafId).length };
  }

  private sessionUiFor(view: TabViewState): SessionUi {
    return {
      targetExpression: view.targetExpression,
      targetHosts: [...view.targetHosts],
      approvalMode: view.approvalMode,
      ...(view.modelId ? { modelId: view.modelId } : {}),
      ...(view.effort ? { effort: view.effort } : {}),
      ...(view.contextTokens > 0 ? { contextTokens: view.contextTokens } : {}),
      ...(view.contextWindow > 0 ? { contextWindow: view.contextWindow } : {}),
    };
  }
}
