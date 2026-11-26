import type { HostConfig } from '../config/types.js';
import type { ConversationContextSnapshot } from '../agent/context.js';
import {
  DEFAULT_SESSION_TITLE,
  SessionStore,
  hasSessionContent,
  titleFromPrompt,
  type SessionFile,
  type SessionSummary,
  type SessionUi,
} from '../agent/session.js';
import { resolveTarget, targetCountLabel } from '../core/target.js';
import type { Redactor } from '../safety/redaction.js';
import type { Tone } from './format.js';
import { buildSessionHistory } from './sessionHistory.js';
import type { SessionTabState, SessionTabTransition, UIState } from './state.js';

export interface SessionRuntime {
  readonly model?: { id: string };
  isBusy(): boolean;
  contextSnapshot(): ConversationContextSnapshot;
  restoreContext(snapshot: ConversationContextSnapshot): void;
  clearContext(): void;
  requestApprovalMode(mode: string): void;
  setEffort(value: string): void;
}

export interface SessionControllerDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  nextTranscriptId: () => string;
  resetStreaming: () => void;
  redactor: () => Redactor;
  runtime: () => SessionRuntime;
  hostConfigs: () => HostConfig[];
  hiddenSessionIds: () => readonly string[];
  setSessionHidden: (id: string, hidden: boolean) => void;
  /** Injection point for tests; defaults to the real sessions directory. */
  store?: SessionStore;
}

/**
 * Owns the current session, its on-disk representation, save scheduling, and
 * resume/new/clear transitions. AppController wires it to the UI and runtime.
 */
export class SessionController {
  private readonly store: SessionStore;
  private session?: SessionFile;
  private sessionChoices: SessionSummary[] = [];
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saveWarningShown = false;
  private switching = false;
  /** /clear removed the current file; do not recreate it from an empty snapshot. */
  private discardEmpty = false;

  constructor(private readonly deps: SessionControllerDeps) {
    this.store = deps.store ?? new SessionStore();
  }

  currentId(): string | undefined {
    return this.session?.meta.id;
  }

  choices(): readonly SessionSummary[] {
    return this.sessionChoices;
  }

  async initialize(resume?: string): Promise<void> {
    if (!resume) {
      // Open the latest saved session that is not closed in the tab strip.
      const hidden = new Set(this.deps.hiddenSessionIds());
      let latest: SessionFile | undefined;
      try {
        for (const summary of await this.store.list()) {
          if (hidden.has(summary.id)) continue;
          latest = await this.store.load(summary.id);
          if (latest) break;
        }
      } catch {
        latest = undefined;
      }
      if (latest) {
        this.session = latest;
        this.restore(latest);
        await this.touchCurrent();
        await this.syncTabs();
        return;
      }
      this.session = this.store.create();
      this.discardEmpty = false;
      this.session.ui = this.sessionUi();
      try {
        await this.store.save(this.session);
      } catch (error) {
        this.deps.notice(`Could not save new session: ${(error as Error).message}`, 'warn');
      }
      await this.syncTabs();
      return;
    }
    const file =
      resume === 'latest' ? await this.store.latest() : await this.store.load(resume);
    if (!file) {
      if (resume === 'latest') {
        this.session = this.store.create();
        this.session.ui = this.sessionUi();
        try {
          await this.store.save(this.session);
        } catch (error) {
          this.deps.notice(`Could not save new session: ${(error as Error).message}`, 'warn');
        }
        await this.syncTabs();
        return;
      }
      throw new Error(`opsh: session "${resume}" was not found.`);
    }
    this.session = file;
    this.restore(file);
    await this.touchCurrent();
    await this.syncTabs();
  }

  async save(): Promise<boolean> {
    const session = this.session;
    if (!session) return true;
    if (this.discardEmpty && !hasSessionContent(session)) return true;
    session.context = this.deps.runtime().contextSnapshot();
    session.ui = this.sessionUi();
    try {
      await this.store.save(session);
      this.discardEmpty = false;
      this.saveWarningShown = false;
      await this.syncTabs();
      return true;
    } catch (error) {
      if (!this.saveWarningShown) {
        this.saveWarningShown = true;
        this.deps.notice(`Could not save session: ${(error as Error).message}`, 'warn');
      }
      return false;
    }
  }

  scheduleSave(): void {
    if (!this.deps.getState().ready) return;
    const id = this.session?.meta.id;
    if (!id) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    const timer = setTimeout(() => {
      this.saveTimer = undefined;
      // A switch may have happened while the timer was pending; never save the
      // new session with the previous one's schedule.
      if (this.session?.meta.id !== id) return;
      void this.save();
    }, 400);
    timer.unref?.();
    this.saveTimer = timer;
  }

  maybeTitle(prompt: string): void {
    if (!this.session || this.session.meta.title !== DEFAULT_SESSION_TITLE) return;
    const title = titleFromPrompt(this.deps.redactor().redact(prompt));
    this.session.meta.title = title;
    const id = this.session.meta.id;
    const tabs = this.deps.getState().sessionTabs.map((tab) =>
      tab.id === id ? { ...tab, title } : tab,
    );
    if (!tabs.some((tab) => tab.id === id)) tabs.push({ id, title });
    this.deps.update({ sessionId: id, sessionTabs: tabs });
  }

  async newSession(): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    try {
      const runtime = this.deps.runtime();
      if (runtime.isBusy()) {
        this.deps.error('Cannot start a new session while a task is running. Stop it first.');
        return;
      }
      if (!(await this.save())) return;
      if (runtime.isBusy()) {
        this.deps.error('Cannot start a new session while a task is running. Stop it first.');
        return;
      }
      // Pressing + on a blank scratch tab swaps it for a fresh one rather than
      // leaving duplicate empty sessions behind.
      if (!this.session || !hasSessionContent(this.session)) {
        await this.replaceBlankSession('new');
        return;
      }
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

  /** Delete the current blank scratch session and open a fresh one. */
  private async replaceBlankSession(action: 'close' | 'new'): Promise<boolean> {
    const old = this.session;
    if (!old) return false;
    const from = { id: old.meta.id, title: old.meta.title };
    // The closed-tab slide only has a slot to work with when it is the only tab.
    const single = this.deps.getState().sessionTabs.length <= 1;
    await this.store.remove(old.meta.id);
    this.deps.setSessionHidden(old.meta.id, false);
    this.sessionChoices = this.sessionChoices.filter((session) => session.id !== old.meta.id);
    const to = await this.startScratchSession(single ? { action, from } : undefined);
    await this.syncTabs(single ? undefined : this.openTransition(to));
    return true;
  }

  /** Switch to a fresh scratch session and reset the visible UI state. */
  private async startScratchSession(transition?: {
    action: 'close' | 'new';
    from: SessionTabState;
  }): Promise<SessionTabState> {
    const runtime = this.deps.runtime();
    runtime.clearContext();
    this.session = this.store.create();
    const to = { id: this.session.meta.id, title: this.session.meta.title };
    this.discardEmpty = false;
    this.deps.update({
      sessionId: to.id,
      ...(transition
        ? {
            sessionTabTransition: {
              seq: (this.deps.getState().sessionTabTransition?.seq ?? 0) + 1,
              kind: 'replace',
              action: transition.action,
              from: transition.from,
              to,
            },
          }
        : {}),
    });
    this.session.ui = this.sessionUi();
    try {
      // A tab created with + is durable even before its first prompt.
      await this.store.save(this.session);
    } catch (error) {
      this.deps.notice(`Could not save new session: ${(error as Error).message}`, 'warn');
    }
    this.deps.resetStreaming();
    this.deps.update({
      transcript: [],
      turns: {},
      activeTurnId: undefined,
      scrollBack: 0,
      showWelcome: false,
      focus: 'input',
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    return to;
  }

  async resume(id: string): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    try {
      const runtime = this.deps.runtime();
      if (runtime.isBusy()) {
        this.deps.error('Cannot switch sessions while a task is running. Stop it first.');
        return;
      }
      if (this.session?.meta.id === id) {
        this.deps.notice('That session is already open.', 'info');
        return;
      }
      const file = await this.store.load(id);
      if (!file) {
        this.deps.error(`Session "${id}" was not found.`);
        return;
      }
      const previous = this.session;
      const discardBlank = previous !== undefined && !hasSessionContent(previous);
      const wasOpen = this.deps.getState().sessionTabs.some((tab) => tab.id === id);
      if (!discardBlank && !(await this.save())) return;
      if (runtime.isBusy()) {
        this.deps.error('Cannot switch sessions while a task is running. Stop it first.');
        return;
      }
      if (previous && discardBlank) {
        // The blank scratch tab has nothing to resume; replace it with the
        // selected session instead of leaving both tabs open.
        await this.store.remove(previous.meta.id);
        this.sessionChoices = this.sessionChoices.filter(
          (session) => session.id !== previous.meta.id,
        );
        this.deps.setSessionHidden(previous.meta.id, false);
      }
      this.session = file;
      this.restore(file);
      await this.touchCurrent();
      await this.syncTabs(
        wasOpen
          ? undefined
          : this.openTransition({ id: file.meta.id, title: file.meta.title }),
      );
    } finally {
      this.switching = false;
    }
  }

  /** Load the saved list and include the current session if it is not on disk yet. */
  async refreshChoices(): Promise<readonly SessionSummary[] | undefined> {
    const runtime = this.deps.runtime();
    if (runtime.isBusy()) {
      this.deps.error('Cannot switch sessions while a task is running. Stop it first.');
      return undefined;
    }
    if (this.session) {
      this.session.context = runtime.contextSnapshot();
      await this.save();
    }
    let sessions: SessionSummary[];
    try {
      sessions = await this.store.list();
    } catch {
      sessions = [];
    }
    if (runtime.isBusy()) {
      this.deps.error('Cannot switch sessions while a task is running. Stop it first.');
      return undefined;
    }
    const current = this.currentSummary();
    if (current && !sessions.some((session) => session.id === current.id)) {
      sessions.unshift(current);
    }
    this.sessionChoices = sessions;
    this.deps.update({
      sessionId: this.session?.meta.id,
      sessionTabs: this.mergeTabs(sessions),
    });
    return this.sessionChoices;
  }

  clear(): boolean {
    const runtime = this.deps.runtime();
    if (runtime.isBusy()) {
      this.deps.error('Cannot clear while a task is running. Stop it with /stop or Esc twice.');
      return false;
    }
    runtime.clearContext();
    this.deps.resetStreaming();
    if (this.session) {
      void this.store.remove(this.session.meta.id);
      this.discardEmpty = true;
      this.session.context = { summary: '', turns: [] };
      this.session.meta.title = DEFAULT_SESSION_TITLE;
      this.session.ui = this.sessionUi();
    }
    if (this.session) {
      const id = this.session.meta.id;
      const title = DEFAULT_SESSION_TITLE;
      const tabs = this.deps.getState().sessionTabs.map((tab) =>
        tab.id === id ? { ...tab, title } : tab,
      );
      if (!tabs.some((tab) => tab.id === id)) tabs.push({ id, title });
      this.deps.update({ sessionId: id, sessionTabs: tabs });
    }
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

  /** Close a tab. Sessions with content are hidden; blank ones are deleted. */
  async hide(id: string): Promise<boolean> {
    if (this.switching) return false;
    if (id === this.session?.meta.id) return this.hideCurrent();
    const tabs = this.deps.getState().sessionTabs;
    const index = tabs.findIndex((tab) => tab.id === id);
    const closing = index >= 0 ? tabs[index] : undefined;
    const transition = closing ? this.closeTransition(closing, index, false) : undefined;
    const remaining = tabs.filter((tab) => tab.id !== id);
    const file = await this.store.load(id);
    if (!file || !hasSessionContent(file)) {
      await this.store.remove(id);
      this.sessionChoices = this.sessionChoices.filter((session) => session.id !== id);
      this.deps.setSessionHidden(id, false);
      this.deps.update({
        sessionTabs: remaining,
        focus: 'input',
        ...(transition ? { sessionTabTransition: transition } : {}),
      });
      return true;
    }
    this.deps.setSessionHidden(id, true);
    this.deps.update({
      sessionTabs: remaining,
      focus: 'input',
      ...(transition ? { sessionTabTransition: transition } : {}),
    });
    return true;
  }

  private async hideCurrent(): Promise<boolean> {
    if (this.switching) return false;
    this.switching = true;
    try {
      const runtime = this.deps.runtime();
      if (runtime.isBusy()) {
        this.deps.error('Cannot close the current tab while a task is running. Stop it first.');
        return false;
      }
      const old = this.session!;
      if (!(await this.save())) return false;
      const tabs = this.deps.getState().sessionTabs;
      const index = tabs.findIndex((tab) => tab.id === old.meta.id);
      const closing = index >= 0 ? tabs[index] : undefined;
      let transition = closing ? this.closeTransition(closing, index, true) : undefined;
      const candidates = [
        ...tabs.slice(index + 1),
        ...tabs.slice(0, Math.max(0, index)).reverse(),
      ].filter((tab) => tab.id !== old.meta.id);
      let next: SessionFile | undefined;
      for (const tab of candidates) {
        const file = await this.store.load(tab.id);
        if (file) {
          next = file;
          break;
        }
      }

      // Closing a lone blank tab swaps it for a fresh scratch tab.
      const blank = !hasSessionContent(old);
      if (!next && blank) return this.replaceBlankSession('close');

      if (blank) {
        // Nothing to resume: drop the file instead of accumulating hidden blanks.
        await this.store.remove(old.meta.id);
        this.sessionChoices = this.sessionChoices.filter((session) => session.id !== old.meta.id);
        this.deps.setSessionHidden(old.meta.id, false);
      } else {
        this.deps.setSessionHidden(old.meta.id, true);
      }
      if (next) {
        this.session = next;
        this.restore(next);
        await this.touchCurrent();
      } else {
        const from = closing ?? { id: old.meta.id, title: old.meta.title };
        await this.startScratchSession({ action: 'close', from });
        transition = undefined;
      }
      await this.syncTabs(transition);
      return true;
    } finally {
      this.switching = false;
    }
  }

  async remove(id: string, title?: string): Promise<boolean> {
    if (this.switching) return false;
    if (id === this.session?.meta.id) {
      if (this.deps.runtime().isBusy()) {
        this.deps.error('Cannot delete the current session while a task is running. Stop it first.');
        return false;
      }
      return this.removeCurrent();
    }
    const removed = await this.store.remove(id);
    if (!removed) {
      this.deps.error(`Session "${title || id}" was not found.`);
      return false;
    }
    this.sessionChoices = this.sessionChoices.filter((session) => session.id !== id);
    this.deps.setSessionHidden(id, false);
    await this.syncTabs();
    return true;
  }

  private async removeCurrent(): Promise<boolean> {
    if (this.switching) return false;
    this.switching = true;
    try {
      const runtime = this.deps.runtime();
      const old = this.session!;
      const tabs = this.deps.getState().sessionTabs;
      const index = tabs.findIndex((tab) => tab.id === old.meta.id);
      const candidates = [
        ...tabs.slice(index + 1),
        ...tabs.slice(0, Math.max(0, index)).reverse(),
      ].filter((tab) => tab.id !== old.meta.id);
      let next: SessionFile | undefined;
      for (const tab of candidates) {
        const file = await this.store.load(tab.id);
        if (file) {
          next = file;
          break;
        }
      }

      // Delete the current file even if it was already gone; the tab is going away.
      await this.store.remove(old.meta.id);
      if (next) {
        this.session = next;
        this.restore(next);
        await this.touchCurrent();
      } else {
        runtime.clearContext();
        this.session = this.store.create();
        this.discardEmpty = false;
        this.deps.update({ sessionId: this.session.meta.id });
        this.session.ui = this.sessionUi();
        try {
          await this.store.save(this.session);
        } catch (error) {
          this.deps.notice(`Could not save new session: ${(error as Error).message}`, 'warn');
        }
        this.deps.resetStreaming();
        this.deps.update({
          transcript: [],
          turns: {},
          activeTurnId: undefined,
          scrollBack: 0,
          showWelcome: false,
          focus: 'input',
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
        });
      }
      this.sessionChoices = this.sessionChoices.filter((session) => session.id !== old.meta.id);
      this.deps.setSessionHidden(old.meta.id, false);
      await this.syncTabs();
      return true;
    } finally {
      this.switching = false;
    }
  }

  /** Mark the current session as the most recently used without changing its content. */
  private async touchCurrent(): Promise<void> {
    if (!this.session) return;
    this.session.ui = this.sessionUi();
    try {
      await this.store.save(this.session);
    } catch {
      // Best effort: switching still works even if the timestamp cannot be updated.
    }
  }

  async saveOnShutdown(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await this.save();
    await this.store.flush();
  }

  private async syncTabs(transition?: SessionTabTransition): Promise<void> {
    let sessions: SessionSummary[];
    try {
      sessions = await this.store.list();
    } catch {
      sessions = [];
    }
    this.deps.update({
      sessionId: this.session?.meta.id,
      sessionTabs: this.mergeTabs(sessions),
      ...(transition ? { sessionTabTransition: transition } : {}),
    });
  }

  /** Preserve the visible tab order while refreshing titles and membership. */
  private mergeTabs(saved: readonly SessionSummary[]): SessionTabState[] {
    const existing = this.deps.getState().sessionTabs;
    const current = this.session
      ? { id: this.session.meta.id, title: this.session.meta.title }
      : undefined;
    const savedById = new Map(saved.map((session) => [session.id, session]));
    const ordered: SessionTabState[] = [];
    for (const tab of existing) {
      const next = savedById.get(tab.id);
      if (next) ordered.push({ id: next.id, title: next.title });
      else if (current?.id === tab.id) ordered.push(current);
    }
    const additions = saved
      .filter((session) => !ordered.some((tab) => tab.id === session.id))
      .map((session) => ({ id: session.id, title: session.title }));
    const merged = [...ordered, ...additions];
    if (current && !merged.some((tab) => tab.id === current.id)) merged.push(current);
    const hidden = new Set(this.deps.hiddenSessionIds());
    return merged
      .filter((tab) => tab.id === current?.id || !hidden.has(tab.id))
      .map((tab) => (current?.id === tab.id ? current : tab));
  }

  private currentSummary(): SessionSummary | undefined {
    const session = this.session;
    if (!session || !hasSessionContent(session)) return undefined;
    return { ...session.meta, turns: session.context.turns.length };
  }

  private sessionUi(): SessionUi {
    const state = this.deps.getState();
    const model = this.deps.runtime().model;
    return {
      targetExpression: state.targetExpression,
      targetHosts: [...state.targetHosts],
      approvalMode: state.approvalMode,
      ...(model?.id ? { modelId: model.id } : {}),
      ...(state.effort ? { effort: state.effort } : {}),
    };
  }

  private restore(file: SessionFile): void {
    this.discardEmpty = false;
    this.deps.setSessionHidden(file.meta.id, false);
    this.deps.update({ sessionId: file.meta.id });
    const runtime = this.deps.runtime();
    runtime.restoreContext(file.context);
    this.deps.resetStreaming();
    const history = buildSessionHistory(file.context, () => this.deps.nextTranscriptId());
    const ui = file.ui;
    const hosts = this.deps.hostConfigs();
    let targetExpression = 'all';
    let targetHosts = hosts.map((host) => host.name);
    const savedHosts = ui?.targetHosts ? new Set(ui.targetHosts) : undefined;
    if (ui?.targetExpression === 'manual' && savedHosts) {
      const names = targetHosts.filter((name) => savedHosts.has(name));
      if (names.length > 0) {
        targetExpression = 'manual';
        targetHosts = names;
      }
    } else if (ui?.targetExpression) {
      try {
        const resolved = resolveTarget(ui.targetExpression, hosts);
        if (resolved.hosts.length > 0) {
          targetExpression = resolved.expression;
          targetHosts = resolved.hosts.map((host) => host.name);
        }
      } catch {
        // Removed or malformed target expression; fall back to all hosts.
      }
    }
    const mode = ui?.approvalMode;
    const applyMode = mode !== undefined && !this.deps.getState().approvalLocked;
    if (mode !== undefined && applyMode) runtime.requestApprovalMode(mode);
    const restoreEffort =
      ui?.effort !== undefined && ui.modelId !== undefined && ui.modelId === runtime.model?.id;
    if (restoreEffort && ui?.effort) runtime.setEffort(ui.effort);
    this.deps.update({
      transcript: history,
      turns: {},
      activeTurnId: undefined,
      scrollBack: 0,
      showWelcome: history.length === 0,
      focus: 'input',
      targetExpression,
      targetHosts,
      targetLabel: targetCountLabel(targetExpression, targetHosts.length, hosts.length),
      ...(mode !== undefined && applyMode ? { approvalMode: mode } : {}),
      ...(restoreEffort && ui?.effort ? { effort: ui.effort } : {}),
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    if (history.length > 0) {
      const turns = file.context.turns.length;
      const older = file.context.summary.trim() ? ' plus earlier context' : '';
      this.deps.notice(
        `Resumed "${file.meta.title}"${turns > 0 ? ` (${turns} earlier turn${turns === 1 ? '' : 's'}${older})` : older ? ' (earlier context)' : ''}.`,
        'info',
      );
    }
    if (ui?.modelId && runtime.model?.id && ui.modelId !== runtime.model.id) {
      this.deps.notice(
        `Session used "${ui.modelId}"; the current model is "${runtime.model.id}".`,
        'info',
      );
    }
  }
}
