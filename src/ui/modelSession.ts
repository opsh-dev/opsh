import type { OpshConfig } from '../config/types.js';
import type { LlmModelConfig } from '../llm/config.js';
import { discoverContextWindow } from '../llm/contextWindow.js';
import { generateSessionTitle } from '../agent/title.js';
import { BTW_SYSTEM_PROMPT, btwMessages } from '../agent/btw.js';
import { isEffortSetting, toReasoningEffort, type EffortSetting } from '../llm/effort.js';
import { createProvider, findAnyModel, modelDisplay, pickInitialModel } from '../llm/registry.js';
import type { LLMMessage, LLMProvider } from '../llm/types.js';
import type { Redactor } from '../safety/redaction.js';
import { terminalSafe } from '../util/terminalText.js';
import type { Tone } from './format.js';
import type { UiPreferences } from './preferences.js';
import type { UIState } from './state.js';

export interface ModelSessionDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  config: () => OpshConfig;
  redactor: () => Redactor;
  preferences: () => UiPreferences;
  /** Current conversation messages for `/btw`. */
  contextMessages: () => LLMMessage[];
}

/**
 * Model-only work for one tab: the active model and provider, reasoning
 * effort, context-window discovery, session titles, and `/btw`. Tasks run in
 * the task server; these helpers call the provider locally.
 */
export class ModelSession {
  /** Provider for `/btw` and titles; tasks use the server's. */
  provider?: LLMProvider;
  activeModel?: LlmModelConfig;
  /** Context window learned from an OpenAI-compatible /models endpoint. */
  private contextWindowOverride?: number;
  /** Last context window persisted with a restored session. */
  private contextWindowHint?: number;
  private effortByModel: Record<string, EffortSetting> = {};
  private btwAbort?: AbortController;

  constructor(private readonly deps: ModelSessionDeps) {}

  get model(): LlmModelConfig | undefined {
    return this.activeModel;
  }

  get modelEffort(): EffortSetting {
    return this.activeModel ? this.effortByModel[this.activeModel.id] ?? 'default' : 'default';
  }

  effectiveContextWindow(): number | undefined {
    const configured = this.activeModel?.contextWindow;
    if (configured && configured > 0) return configured;
    return this.contextWindowOverride ?? this.contextWindowHint;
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

  /** Restore the session's saved window while discovery runs again. */
  setContextWindowHint(window: number | undefined): void {
    if (!window || window <= 0) return;
    if (this.activeModel?.contextWindow && this.activeModel.contextWindow > 0) return;
    this.contextWindowHint = window;
    this.deps.update({ contextWindow: window });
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
    const provider = this.localProvider();
    if (!provider) return undefined;
    return generateSessionTitle(provider, {
      prompt,
      ...(signal ? { signal } : {}),
      ...(model.supportsThinking ? { reasoningEffort: 'low' as const } : {}),
      maxTokens: Math.min(config.llm.maxTokens, 128),
    });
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
      const provider = this.localProvider();
      if (!provider) {
        throw new Error('No AI model is configured. Add one with /models, then try /btw again.');
      }
      const response = await provider.stream(
        {
          system: BTW_SYSTEM_PROMPT,
          messages: btwMessages(this.deps.contextMessages(), safeQuestion),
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
            btw: { ...state, answer: terminalSafe(redactor.redact(raw)), status: 'streaming' },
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
          answer: terminalSafe(redactor.redact(raw || responseText || '(The model returned no text.)')),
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
          error: terminalSafe(redactor.redact(error instanceof Error ? error.message : String(error))),
        },
      });
    } finally {
      if (this.btwAbort === controller) this.btwAbort = undefined;
    }
  }

  /** The active model's provider for model-only requests, or `undefined` without a usable key. */
  private localProvider(): LLMProvider | undefined {
    if (this.provider) return this.provider;
    if (!this.activeModel) return undefined;
    try {
      this.provider = createProvider(this.activeModel, this.deps.config().llm);
    } catch {
      return undefined;
    }
    return this.provider;
  }

  cancelBtw(): void {
    this.btwAbort?.abort();
    this.btwAbort = undefined;
    this.deps.update({ btw: undefined });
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
    const effort = this.effortByModel[model.id] ?? 'default';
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
    if (this.activeModel) {
      this.effortByModel[this.activeModel.id] = effort;
      this.deps.preferences().setSession(this.activeModel.id, this.effortByModel);
    }
  }
}
