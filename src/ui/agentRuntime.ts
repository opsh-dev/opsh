import type { OpshConfig } from '../config/types.js';
import type { LlmModelConfig } from '../llm/config.js';
import { tasksDir } from '../util/paths.js';
import { AgentEngine, type AgentEvent } from '../agent/engine.js';
import type { RunbookDocument } from '../agent/runbooks.js';
import type { TargetRuntime } from '../core/targetRuntime.js';
import { BTW_SYSTEM_PROMPT, btwMessages } from '../agent/btw.js';
import { Workspace } from '../core/workspace.js';
import type { PromptMention } from '../core/types.js';
import { generateSessionTitle } from '../agent/title.js';
import { discoverContextWindow } from '../llm/contextWindow.js';
import { ConversationContext, type ConversationContextSnapshot } from '../agent/context.js';
import { isEffortSetting, toReasoningEffort, type EffortSetting } from '../llm/effort.js';
import {
  createProvider,
  findAnyModel,
  modelDisplay,
  modelPricing,
  pickInitialModel,
} from '../llm/registry.js';
import { retryConfigFor } from '../llm/retry.js';
import type { LLMProvider } from '../llm/types.js';
import type { ApprovalManager } from '../safety/approval.js';
import {
  APPROVAL_MODES,
  APPROVAL_MODE_ORDER,
  isApprovalMode,
  type ApprovalMode,
} from '../safety/modes.js';
import type { Redactor } from '../safety/redaction.js';
import type { ToolExecutor } from '../tools/executor.js';
import type { Tone } from './format.js';
import type { UiPreferences } from './preferences.js';
import type { UIState } from './state.js';
import type { TranscriptStream } from './transcript/transcriptStream.js';
import type { Interaction } from './interaction/types.js';
import type { TranscriptItem } from './transcript/types.js';
import type { RunInfo, RunRequest, RunRequestBase } from '../protocol/types.js';
import type { RemoteRunHandlers, RemoteRuns } from './remote/types.js';

export interface AgentRuntimeDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  config: () => OpshConfig;
  targets: () => TargetRuntime;
  executor: () => ToolExecutor;
  approvals: () => ApprovalManager;
  redactor: () => Redactor;
  stream: () => TranscriptStream;
  enqueueInteraction: (interaction: Interaction) => void;
  preferences: () => UiPreferences;
  onTaskEvent?: (event: AgentEvent) => void;
  /** The daemon, when this TUI runs tasks there; `undefined` runs them in-process. */
  remote?: () => RemoteRuns | undefined;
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
  targetExpression: string;
  targetHosts: string[];
  mode: ApprovalMode;
}

type QueuedRun = QueuedPromptRun | QueuedDirectRun | QueuedRunbookRun;

/**
 * Owns the agent, provider, active model, reasoning-effort persistence, and
 * the task/direct-command entry points. Host and UI state are reached through
 * accessors so the runtime can be tested and replaced independently.
 */
export class AgentRuntime {
  private agent?: AgentEngine;
  private provider?: LLMProvider;
  private activeModel?: LlmModelConfig;
  /** Context window learned from an OpenAI-compatible /models endpoint. */
  private contextWindowOverride?: number;
  /** Last context window persisted with a restored session. */
  private contextWindowHint?: number;
  private effortByModel: Record<string, EffortSetting> = {};
  private abortController?: AbortController;
  private btwAbort?: AbortController;
  private pendingContext?: ConversationContextSnapshot;
  /** Transcript user item for the task currently running, if any. */
  private activePromptItem?: string;
  private readonly queue: QueuedRun[] = [];
  private draining = false;

  constructor(private readonly deps: AgentRuntimeDeps) {}

  get model(): LlmModelConfig | undefined {
    return this.activeModel;
  }

  get modelEffort(): EffortSetting {
    return this.activeModel ? this.effortByModel[this.activeModel.id] ?? 'default' : 'default';
  }

  contextMessages(): ReturnType<AgentEngine['contextMessages']> {
    if (this.agent) return this.agent.contextMessages();
    if (this.pendingContext) {
      const context = new ConversationContext();
      context.restore(this.pendingContext);
      return context.messages();
    }
    return [];
  }

  contextView(): ReturnType<AgentEngine['contextView']> {
    if (this.agent) return this.agent.contextView();
    if (this.pendingContext) {
      const context = new ConversationContext();
      context.restore(this.pendingContext);
      return context.view();
    }
    return {
      summary: '',
      turns: [],
      messages: [],
      estimatedTokens: 0,
    };
  }

  contextSnapshot(): ConversationContextSnapshot {
    return this.agent?.contextSnapshot() ?? this.pendingContext ?? { summary: '', turns: [] };
  }

  restoreContext(snapshot: ConversationContextSnapshot): void {
    if (this.agent) this.agent.restoreContext(snapshot);
    else this.pendingContext = structuredClone(snapshot);
  }

  clearContext(): void {
    this.pendingContext = undefined;
    this.agent?.clearContext();
  }

  restore(): void {
    const preferences = this.deps.preferences();
    this.effortByModel = preferences.effortByModel;
    this.activeModel = pickInitialModel(this.deps.config().llm, preferences.activeModel);
    this.contextWindowOverride = undefined;
    this.contextWindowHint = undefined;
    // Let the tab's view and persisted values land before discovery updates it.
    queueMicrotask(() => this.startContextDiscovery());
  }

  private effectiveContextWindow(): number | undefined {
    const configured = this.activeModel?.contextWindow;
    if (configured && configured > 0) return configured;
    return this.contextWindowOverride ?? this.contextWindowHint;
  }

  /** Restore the session's saved window while discovery runs again. */
  setContextWindowHint(window: number | undefined): void {
    if (!window || window <= 0) return;
    if (this.activeModel?.contextWindow && this.activeModel.contextWindow > 0) return;
    this.contextWindowHint = window;
    this.deps.update({ contextWindow: window });
    if (this.agent) {
      const model = this.activeModel;
      const config = this.deps.config();
      const maxTokens = Math.min(
        config.llm.maxTokens,
        model?.maxOutputTokens ?? config.llm.maxTokens,
      );
      this.agent.setModelLimits(window, maxTokens);
    }
  }

  /** Discover a missing context window from an OpenAI-compatible endpoint. */
  private startContextDiscovery(): void {
    const model = this.activeModel;
    if (!model || (model.contextWindow && model.contextWindow > 0)) return;
    if (this.contextWindowOverride) return;
    const config = this.deps.config();
    void discoverContextWindow(model, config.llm).then((window) => {
      if (!window || this.activeModel !== model) return;
      if (model.contextWindow && model.contextWindow > 0) return;
      this.contextWindowOverride = window;
      this.deps.update({ contextWindow: window });
      if (this.agent) {
        const maxTokens = Math.min(
          config.llm.maxTokens,
          model.maxOutputTokens ?? config.llm.maxTokens,
        );
        this.agent.setModelLimits(window, maxTokens);
      }
    });
  }

  /**
   * Name a new session from its first message. The title request is separate
   * from the task, uses no tools, and is intentionally cheap: the active model
   * with low reasoning effort.
   */
  async suggestTitle(prompt: string, signal?: AbortSignal): Promise<string | undefined> {
    const model = this.activeModel;
    if (!model || signal?.aborted) return undefined;
    const config = this.deps.config();
    let provider = this.provider;
    if (!provider) {
      try {
        provider = createProvider(model, config.llm);
        this.provider = provider;
      } catch {
        return undefined;
      }
    }
    return generateSessionTitle(provider, {
      prompt,
      ...(signal ? { signal } : {}),
      ...(model.supportsThinking ? { reasoningEffort: 'low' as const } : {}),
      maxTokens: Math.min(config.llm.maxTokens, 128),
    });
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

  /**
   * Answer a side question with the current model and session context. The
   * exchange is intentionally not recorded in the conversation, transcript,
   * task history, or audit log.
   */
  async runBtw(question: string): Promise<void> {
    const text = question.trim();
    if (!text) return;
    const active = this.deps.getState().btw;
    if (active?.status === 'loading' || active?.status === 'streaming') {
      this.deps.notice('A /btw answer is already in progress.', 'warn');
      return;
    }

    const config = this.deps.config();
    const redactor = this.deps.redactor();
    const safeQuestion = redactor.redact(text);
    const controller = new AbortController();
    this.btwAbort?.abort();
    this.btwAbort = controller;
    // Open the panel before any provider/model setup so the operator sees the
    // request immediately, then stream into it.
    this.deps.update({
      btw: { question: safeQuestion, answer: '', status: 'loading', scroll: 0 },
    });

    let raw = '';
    const effort = toReasoningEffort(this.modelEffort);
    try {
      if (!this.provider) await this.ensureAgent();
      if (controller.signal.aborted) return;
      const provider = this.provider;
      if (!provider) {
        throw new Error('No AI model is configured. Add one with /models, then try /btw again.');
      }
      const response = await provider.stream(
        {
          system: BTW_SYSTEM_PROMPT,
          messages: btwMessages(this.contextMessages(), safeQuestion),
          tools: [],
          maxTokens: Math.min(config.llm.maxTokens, 2_048),
          temperature: config.llm.temperature,
          ...(effort ? { reasoningEffort: effort } : {}),
        },
        (event) => {
          if (event.type !== 'text-delta') return;
          raw += event.text;
          const state = this.deps.getState().btw;
          if (!state) return;
          this.deps.update({
            btw: { ...state, answer: redactor.redact(raw), status: 'streaming' },
          });
        },
        controller.signal,
      );

      const state = this.deps.getState().btw;
      if (!state) return;
      const responseText = response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('\n');
      this.deps.update({
        btw: {
          ...state,
          answer: redactor.redact(raw || responseText || '(The model returned no text.)'),
          status: 'done',
        },
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      const state = this.deps.getState().btw;
      if (!state) return;
      this.deps.update({
        btw: {
          ...state,
          status: 'error',
          error: redactor.redact(error instanceof Error ? error.message : String(error)),
        },
      });
    } finally {
      if (this.btwAbort === controller) this.btwAbort = undefined;
    }
  }

  cancelBtw(): void {
    this.btwAbort?.abort();
    this.btwAbort = undefined;
    this.deps.update({ btw: undefined });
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
    this.setActiveApprovalMode(run.mode);
    const remote = this.deps.remote?.();
    if (remote) await this.startRemote(run, remote);
    else if (run.kind === 'prompt') await this.startPrompt(run);
    else if (run.kind === 'runbook') await this.startRunbook(run);
    else await this.startDirect(run);
  }

  private async startPrompt(run: QueuedPromptRun): Promise<void> {
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent(run.mode);
      this.requireProvider(agent);
      this.startContextDiscovery();
    } catch (error) {
      this.removeRunItem(run.id);
      this.deps.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.deps.stream().resetStreaming();
    this.deps.stream().setDirectUserItem(undefined);
    const turnId = this.deps.stream().beginTurn();
    this.activateRunItem(run.id, turnId);
    this.activePromptItem = run.id;
    this.deps.update({
      taskRunning: true,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    try {
      const task = await agent.runTask({
        prompt: run.prompt,
        targetExpression: run.targetExpression,
        targetHosts: run.targetHosts,
        ...(run.workspace ? { workspace: run.workspace } : {}),
        ...(run.mentions && run.mentions.length > 0 ? { mentions: run.mentions } : {}),
        signal: controller.signal,
        onEvent: (event) => this.handleEvent(event),
      });
      this.deps.stream().setCurrentTask(task);
    } catch (error) {
      this.deps.error(this.deps.redactor().redact((error as Error).message));
    } finally {
      this.deps.stream().finishTurn();
      this.activePromptItem = undefined;
      this.deps.update({ taskRunning: false, cancelArmed: false });
      this.abortController = undefined;
    }
  }

  private async startRunbook(run: QueuedRunbookRun): Promise<void> {
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent(run.mode);
    } catch (error) {
      this.removeRunItem(run.id);
      this.deps.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.deps.stream().resetStreaming();
    this.deps.stream().setDirectUserItem(undefined);
    const turnId = this.deps.stream().beginTurn();
    this.activateRunItem(run.id, turnId);
    this.activePromptItem = run.id;
    this.deps.update({
      taskRunning: true,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    try {
      await agent.runRunbook({
        runbook: run.runbook,
        variables: run.variables,
        targetExpression: run.targetExpression,
        targetHosts: run.targetHosts,
        signal: controller.signal,
        confirmRunbook: true,
        onEvent: (event) => this.handleEvent(event),
      });
    } catch (error) {
      this.deps.error(this.deps.redactor().redact((error as Error).message));
    } finally {
      this.deps.stream().finishTurn();
      this.activePromptItem = undefined;
      this.deps.update({ taskRunning: false, cancelArmed: false });
      this.abortController = undefined;
    }
  }

  private async startDirect(run: QueuedDirectRun): Promise<void> {
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent(run.mode);
    } catch (error) {
      this.removeRunItem(run.id);
      this.deps.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.deps.stream().resetStreaming();
    this.activateRunItem(run.id);
    this.activePromptItem = run.id;
    this.deps.stream().setDirectUserItem(run.id);
    this.deps.update({
      taskRunning: true,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    try {
      await agent.runDirectCommand({
        command: run.command,
        prompt: `/run ${run.command}`,
        targetExpression: run.targetExpression,
        targetHosts: run.targetHosts,
        ...(run.sudo ? { sudo: true } : {}),
        ...(run.timeout ? { timeout: run.timeout } : {}),
        signal: controller.signal,
        onEvent: (event) => this.handleEvent(event),
      });
    } catch (error) {
      this.deps.error(this.deps.redactor().redact((error as Error).message));
    } finally {
      this.deps.stream().setDirectUserItem(undefined);
      this.activePromptItem = undefined;
      this.deps.update({ taskRunning: false, cancelArmed: false });
      this.abortController = undefined;
    }
  }

  /** Run a queued task in the daemon. The transcript and tab state match an in-process run. */
  private async startRemote(run: QueuedRun, remote: RemoteRuns): Promise<void> {
    if (run.kind === 'prompt' && !this.activeModel) {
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
          : { ...base, kind: 'runbook', runbook: run.runbook, variables: run.variables, confirmRunbook: true };
    await this.followRemote(run.id, run.kind, (handlers, signal) => remote.start(request, handlers, signal));
  }

  /**
   * Follow a daemon run that is already in flight for this session, for
   * example one started before the TUI was last closed. New prompts queue
   * behind it, as they would behind a local task.
   */
  async reattach(run: RunInfo): Promise<void> {
    const remote = this.deps.remote?.();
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
    const window = this.effectiveContextWindow();
    return {
      ...(sessionId ? { sessionId, persistSession: true } : {}),
      cwd: state.workspaceRoot || process.cwd(),
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      mode: run.mode,
      ...(this.activeModel ? { modelId: this.activeModel.id } : {}),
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

  private approvalPolicy(mode: ApprovalMode): { confirmMultiHost: boolean; planFirst: boolean } {
    const preset = APPROVAL_MODES[mode];
    return {
      confirmMultiHost: preset.multiHostConfirmation,
      planFirst: preset.planFirst,
    };
  }

  private async ensureAgent(mode: ApprovalMode = this.deps.getState().approvalMode): Promise<AgentEngine> {
    if (this.agent) return this.agent;
    const config = this.deps.config();
    if (!config) throw new Error('opsh is not initialized');
    try {
      this.provider = this.activeModel ? createProvider(this.activeModel, config.llm) : undefined;
    } catch (error) {
      this.provider = undefined;
    }
    const pricing = modelPricing(this.activeModel, config.llm);
    const maxTokens = Math.min(
      config.llm.maxTokens,
      this.activeModel?.maxOutputTokens ?? config.llm.maxTokens,
    );
    this.agent = new AgentEngine({
      ...(this.provider ? { provider: this.provider } : {}),
      executor: this.deps.executor(),
      approvals: this.deps.approvals(),
      redactor: this.deps.redactor(),
      targets: this.deps.targets(),
      maxToolIterations: config.app.maxToolIterations,
      maxToolResultChars: config.app.maxToolResultChars,
      maxContextChars: config.app.maxContextChars,
      compactionKeepTokens: config.app.compactionKeepTokens,
      ...(this.effectiveContextWindow()
        ? { contextWindow: this.effectiveContextWindow()! }
        : {}),
      maxTokens,
      temperature: config.llm.temperature,
      ...(toReasoningEffort(this.deps.getState().effort)
        ? { reasoningEffort: toReasoningEffort(this.deps.getState().effort)! }
        : {}),
      maxCostUsd: config.llm.maxCostUsd,
      llmRetry: retryConfigFor(this.activeModel, config.llm),
      inputCostPerMTok: pricing.inputPerMTok,
      outputCostPerMTok: pricing.outputPerMTok,
      cacheReadCostPerMTok: pricing.cacheReadPerMTok,
      cacheWriteCostPerMTok: pricing.cacheWritePerMTok,
      confirmThreshold: config.app.confirmThreshold,
      ...this.approvalPolicy(mode),
      tasksDir: tasksDir(),
      onEvent: (event) => this.handleEvent(event),
    });
    if (this.pendingContext) {
      this.agent.restoreContext(this.pendingContext);
      this.pendingContext = undefined;
    }
    return this.agent;
  }

  private requireProvider(agent: AgentEngine): void {
    if (this.provider && agent.hasProvider()) return;
    if (!this.activeModel) {
      throw new Error('opsh: no AI model is selected. Add llm.models entries in config.yaml, then choose one with /models.');
    }
    try {
      this.provider = createProvider(this.activeModel, this.deps.config().llm);
      agent.setProvider(this.provider);
    } catch (error) {
      throw error;
    }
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
    // keeps the mode it started with; the next queued or fresh task applies it.
    this.deps.update({ approvalMode: arg });
    if (!state.taskRunning && !this.draining && this.queue.length === 0) {
      this.applyApprovalMode(arg);
    }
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

  private setActiveApprovalMode(mode: ApprovalMode): void {
    const preset = APPROVAL_MODES[mode];
    this.deps.approvals().setMode(mode);
    this.agent?.setApprovalPolicy(preset.multiHostConfirmation, preset.planFirst);
  }

  private applyApprovalMode(mode: ApprovalMode): void {
    if (this.deps.getState().approvalLocked) return;
    this.setActiveApprovalMode(mode);
    this.deps.update({ approvalMode: mode });
  }

  async selectModel(id: string): Promise<void> {
    const state = this.deps.getState();
    const config = this.deps.config();
    if (state.taskRunning) {
      this.deps.error('Cannot switch models while a task is running.');
      return;
    }
    const model = findAnyModel(config.llm, id);
    if (!model) {
      this.deps.error(`Unknown model "${id}". Use /models to choose a configured or preset model.`);
      return;
    }
    let provider: LLMProvider | undefined;
    let providerWarning: string | undefined;
    try {
      provider = createProvider(model, config.llm);
    } catch (error) {
      const message = (error as Error).message;
      if (/API key/i.test(message)) {
        providerWarning = message;
      } else {
        this.deps.error(message);
        return;
      }
    }
    this.activeModel = model;
    this.contextWindowOverride = undefined;
    this.contextWindowHint = undefined;
    this.provider = provider;
    if (provider) this.agent?.setProvider(provider);
    else this.agent?.clearProvider();
    const pricing = modelPricing(model, config.llm);
    this.agent?.setPricing(
      pricing.inputPerMTok,
      pricing.outputPerMTok,
      pricing.cacheReadPerMTok,
      pricing.cacheWritePerMTok,
    );
    this.agent?.setLlmRetry(retryConfigFor(model, config.llm));
    const maxTokens = Math.min(
      config.llm.maxTokens,
      model.maxOutputTokens ?? config.llm.maxTokens,
    );
    this.agent?.setModelLimits(model.contextWindow, maxTokens);
    const effort = this.effortByModel[model.id] ?? 'default';
    this.agent?.setReasoningEffort(effort);
    this.deps.update({
      modelId: model.id,
      modelLabel: modelDisplay(model),
      effort,
      contextWindow: model.contextWindow ?? 0,
    });
    this.deps.preferences().setSession(this.activeModel?.id, this.effortByModel);
    this.startContextDiscovery();
    if (providerWarning) {
      this.deps.notice(`Active model: ${modelDisplay(model)}. ${providerWarning}`, 'warn');
    }
  }

  setEffort(value: string): void {
    const effort = value.toLowerCase();
    if (!isEffortSetting(effort)) {
      this.deps.error(`Unknown effort "${value}". Use /effort to choose default, low, medium, or high.`);
      return;
    }
    if (this.deps.getState().taskRunning) {
      this.deps.error('Cannot change reasoning effort while a task is running. Stop it with /stop or Esc twice.');
      return;
    }
    this.deps.update({ effort });
    this.agent?.setReasoningEffort(effort);
    if (this.activeModel) {
      this.effortByModel[this.activeModel.id] = effort;
      this.deps.preferences().setSession(this.activeModel.id, this.effortByModel);
    }
  }

  /** Abort a running task and discard everything waiting behind it. */
  cancel(): void {
    this.clearQueue();
    this.abortController?.abort();
  }
}
