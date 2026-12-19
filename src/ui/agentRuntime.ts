import type { OpshConfig } from '../config/types.js';
import type { LlmModelConfig } from '../llm/config.js';
import type { AgentEvent } from '../agent/engine.js';
import type { RunbookDocument } from '../agent/runbooks.js';
import { Workspace } from '../core/workspace.js';
import type { PromptMention } from '../core/types.js';
import { ConversationContext } from '../agent/context.js';
import type { ConversationContextSnapshot } from '../schema/session.js';
import type { EffortSetting } from '../llm/effort.js';
import type { LLMMessage } from '../llm/types.js';
import { APPROVAL_MODE_ORDER, isApprovalMode, type ApprovalMode } from '../safety/modes.js';
import type { Redactor } from '../safety/redaction.js';
import type { UiTranscriptDeps } from './controllerDeps.js';
import { ModelSession } from './modelSession.js';
import type { UiPreferences } from './preferences.js';
import type { TranscriptStream } from './transcript/transcriptStream.js';
import type { Interaction } from './interaction/types.js';
import type { RunInfo, RunRequest, RunRequestBase } from '../protocol/types.js';
import type { RemoteRunHandlers, RemoteRuns } from './remote/types.js';

export interface AgentRuntimeDeps extends UiTranscriptDeps {
  config: () => OpshConfig;
  redactor: () => Redactor;
  stream: () => TranscriptStream;
  enqueueInteraction: (interaction: Interaction) => void;
  preferences: () => UiPreferences;
  onTaskEvent?: (event: AgentEvent) => void;
  /**
   * The server that runs this tab's tasks: the shared daemon or this TUI's
   * private one. `undefined` only while it is being replaced.
   */
  backend: () => RemoteRuns | undefined;
  /** Durable session this runtime belongs to, sent with daemon runs. */
  sessionId?: () => string | undefined;
}

interface QueuedPromptRun {
  kind: 'prompt';
  id: string;
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  mode: ApprovalMode;
  workspace?: Workspace;
  mentions?: PromptMention[];
}

interface QueuedDirectRun {
  kind: 'direct';
  id: string;
  command: string;
  sudo: boolean;
  timeout?: number;
  targetExpression: string;
  targetHosts: string[];
  mode: ApprovalMode;
}

interface QueuedRunbookRun {
  kind: 'runbook';
  id: string;
  runbook: RunbookDocument;
  variables: Record<string, string>;
  secretVariables: Record<string, string>;
  targetExpression: string;
  targetHosts: string[];
  mode: ApprovalMode;
}

type QueuedRun = QueuedPromptRun | QueuedDirectRun | QueuedRunbookRun;

/**
 * One tab's conversation, active model, reasoning effort, and task queue.
 * Every task, direct command, and runbook runs in a server (the shared daemon
 * or this TUI's private one) through the same protocol; this class sends the
 * request and the conversation, renders the events, and takes the updated
 * conversation back. Only model-only helpers (`/btw`, session titles, context
 * window discovery) call the provider from this process.
 */
export class AgentRuntime {
  private readonly modelSession: ModelSession;
  private abortController?: AbortController;
  private readonly context = new ConversationContext();
  /** Transcript user item for the task currently running, if any. */
  private activePromptItem?: string;
  private readonly queue: QueuedRun[] = [];
  private draining = false;

  constructor(private readonly deps: AgentRuntimeDeps) {
    this.modelSession = new ModelSession({
      getState: deps.getState,
      update: deps.update,
      notice: deps.notice,
      error: deps.error,
      config: deps.config,
      redactor: deps.redactor,
      preferences: deps.preferences,
      contextMessages: () => this.context.messages(),
    });
  }

  get model(): LlmModelConfig | undefined {
    return this.modelSession.model;
  }

  get modelEffort(): EffortSetting {
    return this.modelSession.modelEffort;
  }

  contextMessages(): LLMMessage[] {
    return this.context.messages();
  }

  contextView(): ReturnType<ConversationContext['view']> {
    return this.context.view();
  }

  contextSnapshot(): ConversationContextSnapshot {
    return this.context.snapshot();
  }

  restoreContext(snapshot: ConversationContextSnapshot): void {
    this.context.restore(structuredClone(snapshot));
  }

  clearContext(): void {
    this.context.clear();
  }

  restore(): void {
    this.modelSession.restore();
  }

  setContextWindowHint(window: number | undefined): void {
    this.modelSession.setContextWindowHint(window);
  }

  suggestTitle(prompt: string, signal?: AbortSignal): Promise<string | undefined> {
    return this.modelSession.suggestTitle(prompt, signal);
  }

  async runPrompt(raw: string): Promise<void> {
    const prompt = raw.trim();
    if (!prompt) return;
    const state = this.deps.getState();
    let workspace: Workspace | undefined;
    if (state.workspaceRoot) {
      try {
        workspace = new Workspace(state.workspaceRoot);
      } catch (error) {
        this.deps.error(this.deps.redactor().redact((error as Error).message));
        return;
      }
    }
    if (state.targetHosts.length === 0 && !workspace) {
      this.deps.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    const mentions = workspace ? workspace.mentionsInPromptSync(prompt) : [];
    const busy = state.taskRunning || this.draining || this.queue.length > 0;
    const id = this.addRunItem(prompt, state.approvalMode, busy, mentions);
    this.queue.push({
      kind: 'prompt',
      id,
      prompt,
      targetExpression: state.targetExpression,
      targetHosts: [...state.targetHosts],
      mode: state.approvalMode,
      ...(workspace ? { workspace } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
    });
    await this.drain();
  }

  async runRunbook(
    runbook: RunbookDocument,
    variables: Record<string, string>,
    secretVariables: Record<string, string>,
    targetExpression: string,
    targetHosts: string[],
  ): Promise<void> {
    const state = this.deps.getState();
    if (targetHosts.length === 0) {
      this.deps.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    const busy = state.taskRunning || this.draining || this.queue.length > 0;
    const id = this.addRunItem(`/runbook ${runbook.name}`, state.approvalMode, busy);
    this.queue.push({
      kind: 'runbook',
      id,
      runbook,
      variables,
      secretVariables,
      targetExpression,
      targetHosts: [...targetHosts],
      mode: state.approvalMode,
    });
    await this.drain();
  }

  async runDirect(raw: string): Promise<void> {
    const state = this.deps.getState();
    let rest = raw.trim();
    let sudo = false;
    let timeout: number | undefined;
    for (;;) {
      const flag = /^--(sudo|timeout)(?:\s+(\S+))?(?:\s+|$)/.exec(rest);
      if (!flag) break;
      if (flag[1] === 'sudo') {
        sudo = true;
        rest = rest.slice(flag[0].length);
        continue;
      }
      const seconds = Number(flag[2]);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        this.deps.error('opsh: /run --timeout requires a positive number of seconds.');
        return;
      }
      timeout = seconds;
      rest = rest.slice(flag[0].length);
    }
    const command = rest.trim();
    if (!command) {
      this.deps.error('Enter a command in the /run menu. Options: --sudo and --timeout seconds.');
      return;
    }
    if (state.targetHosts.length === 0) {
      this.deps.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    const busy = state.taskRunning || this.draining || this.queue.length > 0;
    const id = this.addRunItem(
      `/run ${sudo ? '--sudo ' : ''}${command}`,
      state.approvalMode,
      busy,
    );
    this.queue.push({
      kind: 'direct',
      id,
      command,
      sudo,
      ...(timeout ? { timeout } : {}),
      targetExpression: state.targetExpression,
      targetHosts: [...state.targetHosts],
      mode: state.approvalMode,
    });
    await this.drain();
  }

  /** Answer a side question using the local model session. */
  runBtw(question: string): Promise<void> {
    return this.modelSession.runBtw(question);
  }

  cancelBtw(): void {
    this.modelSession.cancelBtw();
  }

  private addRunItem(
    text: string,
    mode: ApprovalMode,
    queued: boolean,
    mentions: PromptMention[] = [],
  ): string {
    const id = this.deps.nextTranscriptId();
    // Sending returns to the newest output. A queued run that starts later must
    // not move what the operator is reading.
    this.deps.update({ scrollBack: 0 });
    this.deps.addTranscript({
      id,
      kind: 'user',
      text: this.deps.redactor().redact(text),
      at: Date.now(),
      mode,
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(queued ? { queued: true } : {}),
    });
    return id;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const run = this.queue.shift()!;
        try {
          await this.startRun(run);
        } catch (error) {
          this.removeRunItem(run.id);
          this.deps.error(this.deps.redactor().redact((error as Error).message));
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async startRun(run: QueuedRun): Promise<void> {
    const backend = this.deps.backend();
    if (!backend) {
      this.removeRunItem(run.id);
      this.deps.error('opsh: the task server is not available. Restart opsh.');
      return;
    }
    await this.startRemote(run, backend);
  }

  /** Send a queued task to the server and render it as it runs. */
  private async startRemote(run: QueuedRun, remote: RemoteRuns): Promise<void> {
    if (run.kind === 'prompt' && !this.modelSession.activeModel) {
      this.removeRunItem(run.id);
      this.deps.error('opsh: no AI model is selected. Add llm.models entries in config.yaml, then choose one with /models.');
      return;
    }
    const base = this.remoteRequestBase(run);
    const request: RunRequest =
      run.kind === 'prompt'
        ? {
            ...base,
            kind: 'prompt',
            prompt: run.prompt,
            ...(run.workspace ? { workspaceRoot: run.workspace.root } : {}),
            ...(run.mentions && run.mentions.length > 0 ? { mentions: run.mentions } : {}),
          }
        : run.kind === 'direct'
          ? {
              ...base,
              kind: 'direct',
              command: run.command,
              ...(run.sudo ? { sudo: true } : {}),
              ...(run.timeout ? { timeout: run.timeout } : {}),
            }
          : {
              ...base,
              kind: 'runbook',
              runbook: run.runbook,
              variables: run.variables,
              ...(Object.keys(run.secretVariables).length > 0
                ? { secretVariables: run.secretVariables }
                : {}),
              confirmRunbook: true,
            };
    await this.followRemote(run.id, run.kind, (handlers, signal) => remote.start(request, handlers, signal));
  }

  /**
   * Follow a daemon run that is already in flight for this session, for
   * example one started before the TUI was last closed. New prompts queue
   * behind it, as they would behind a local task.
   */
  async reattach(run: RunInfo): Promise<void> {
    const remote = this.deps.backend();
    if (!remote || this.isBusy()) return;
    const id = this.addRunItem(run.label, run.mode, false);
    this.draining = true;
    try {
      await this.followRemote(id, run.kind, (handlers, signal) => remote.attach(run, handlers, signal));
    } finally {
      this.draining = false;
    }
    await this.drain();
  }

  private remoteRequestBase(run: QueuedRun): RunRequestBase {
    const state = this.deps.getState();
    const sessionId = this.deps.sessionId?.();
    const window = this.modelSession.effectiveContextWindow();
    return {
      ...(sessionId ? { sessionId, persistSession: true } : {}),
      cwd: state.workspaceRoot || process.cwd(),
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      mode: run.mode,
      ...(this.modelSession.activeModel ? { modelId: this.modelSession.activeModel.id } : {}),
      effort: state.effort,
      ...(window ? { contextWindow: window } : {}),
      context: this.contextSnapshot(),
      approvals: { kind: 'interactive' },
    };
  }

  private async followRemote(
    itemId: string,
    kind: QueuedRun['kind'],
    launch: (handlers: RemoteRunHandlers, signal: AbortSignal) => Promise<RunInfo | undefined>,
  ): Promise<void> {
    const direct = kind === 'direct';
    const controller = new AbortController();
    this.abortController = controller;
    this.deps.stream().resetStreaming();
    if (direct) {
      this.activateRunItem(itemId);
      this.deps.stream().setDirectUserItem(itemId);
    } else {
      this.deps.stream().setDirectUserItem(undefined);
      this.activateRunItem(itemId, this.deps.stream().beginTurn());
    }
    this.activePromptItem = itemId;
    this.deps.update({
      taskRunning: true,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    let started = false;
    try {
      const result = await launch(
        {
          event: (event, context) => {
            started = true;
            // The final conversation must be in place before task-end saves the session.
            if (context) this.restoreContext(context);
            if (event.type === 'task-end' && kind === 'prompt') this.deps.stream().setCurrentTask(event.task);
            this.handleEvent(event);
          },
          end: (_run, context) => {
            if (context) this.restoreContext(context);
          },
        },
        controller.signal,
      );
      if (!result) {
        this.deps.notice(
          'Lost the connection to the opsh daemon; the task keeps running there. Reopen this session to follow it.',
          'warn',
        );
      } else if (result.error && result.status === 'failed') {
        this.deps.error(this.deps.redactor().redact(result.error));
      }
    } catch (error) {
      if (!started) this.removeRunItem(itemId);
      this.deps.error(this.deps.redactor().redact((error as Error).message));
    } finally {
      if (direct) this.deps.stream().setDirectUserItem(undefined);
      else this.deps.stream().finishTurn();
      this.activePromptItem = undefined;
      this.deps.update({ taskRunning: false, cancelArmed: false });
      this.abortController = undefined;
    }
  }

  private activateRunItem(id: string, turnId?: string): void {
    const transcript = this.deps.getState().transcript;
    const item = transcript.find((entry) => entry.kind === 'user' && entry.id === id);
    if (!item || item.kind !== 'user') return;
    const active = {
      ...item,
      queued: false,
      ...(turnId ? { turnId } : {}),
    };
    // A queued prompt was appended while its predecessor was still running, so
    // older task output (and the final summary) can sit after it in the array.
    // Move the starting prompt below all finished output but keep later queued
    // prompts behind it, in their original order.
    const settled = transcript.filter(
      (entry) => entry.id !== id && !(entry.kind === 'user' && entry.queued),
    );
    const waiting = transcript.filter(
      (entry) => entry.kind === 'user' && entry.queued && entry.id !== id,
    );
    this.deps.update({ transcript: [...settled, active, ...waiting] });
  }

  private removeRunItem(id: string): void {
    const transcript = this.deps
      .getState()
      .transcript.filter((item) => !(item.kind === 'user' && item.id === id));
    this.deps.update({ transcript });
  }

  private clearQueue(): void {
    this.queue.length = 0;
    const transcript = this.deps.getState().transcript;
    if (!transcript.some((item) => item.kind === 'user' && item.queued)) return;
    this.deps.update({
      transcript: transcript.filter((item) => !(item.kind === 'user' && item.queued)),
    });
  }

  isBusy(): boolean {
    return this.deps.getState().taskRunning || this.draining || this.queue.length > 0;
  }

  private handleEvent(event: AgentEvent): void {
    if (event.type === 'task-start') {
      this.setSessionTurnId(this.activePromptItem, event.task.id);
    }
    this.deps.stream().handleAgentEvent(event);
    this.deps.onTaskEvent?.(event);
  }

  /** Attach the durable session turn id to the prompt that started it. */
  private setSessionTurnId(itemId: string | undefined, turnId: string): void {
    if (!itemId) return;
    const transcript = this.deps.getState().transcript;
    let changed = false;
    const next = transcript.map((item) => {
      if (item.kind !== 'user' || item.id !== itemId) return item;
      if (item.sessionTurnId === turnId) return item;
      changed = true;
      return { ...item, sessionTurnId: turnId };
    });
    if (changed) this.deps.update({ transcript: next });
  }

  requestApprovalMode(arg: string): void {
    const state = this.deps.getState();
    if (state.approvalLocked) {
      this.deps.error('Mode is locked to Plan by configuration. Edit approval.profile and restart to change it.');
      return;
    }
    if (!isApprovalMode(arg)) {
      this.deps.error(`Mode "${arg}" is not selectable. Use /policy to choose ${APPROVAL_MODE_ORDER.join(' or ')}.`);
      return;
    }
    if (arg === state.approvalMode) return;
    // The prompt box always shows the operator's next choice. A running task
    // keeps the mode it started with; each queued run carries its own.
    this.deps.update({ approvalMode: arg });
  }

  cycleApprovalMode(): void {
    const state = this.deps.getState();
    if (state.approvalLocked) {
      this.requestApprovalMode(state.approvalMode);
      return;
    }
    const index = APPROVAL_MODE_ORDER.indexOf(state.approvalMode);
    const next = APPROVAL_MODE_ORDER[(index + 1) % APPROVAL_MODE_ORDER.length];
    if (next) this.requestApprovalMode(next);
  }

  selectModel(id: string): Promise<void> {
    return this.modelSession.selectModel(id);
  }

  setEffort(value: string): void {
    this.modelSession.setEffort(value);
  }

  /** Abort a running task and discard everything waiting behind it. */
  cancel(): void {
    this.clearQueue();
    this.abortController?.abort();
  }
}
