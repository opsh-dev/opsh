import type { HostConfig, LlmModelConfig, OpshConfig } from '../config/types.js';
import type { OpshState } from '../config/state.js';
import { saveState } from '../config/state.js';
import { tasksDir } from '../config/paths.js';
import { AgentEngine, type AgentEvent } from '../core/agent.js';
import { isEffortSetting, toReasoningEffort, type EffortSetting } from '../llm/effort.js';
import {
  createProvider,
  findModel,
  modelDisplay,
  modelPricing,
  pickInitialModel,
} from '../llm/registry.js';
import type { LLMProvider } from '../llm/types.js';
import type { ApprovalManager } from '../safety/approval.js';
import { APPROVAL_MODES, isApprovalMode, type ApprovalMode } from '../safety/modes.js';
import type { Redactor } from '../safety/redaction.js';
import type { ConnectionManager } from '../ssh/manager.js';
import type { ToolExecutor } from '../tools/executor.js';
import { countLabel, type Tone } from './format.js';
import type { UIState } from './state.js';
import type { TranscriptStream } from './transcriptStream.js';
import type { Interaction, TranscriptItem } from './types.js';

export interface AgentRuntimeDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  notice: (text: string, tone?: Tone) => void;
  toast?: (text: string, tone?: Tone, durationMs?: number) => void;
  error: (text: string) => void;
  config: () => OpshConfig;
  hosts: () => HostConfig[];
  manager: () => ConnectionManager;
  executor: () => ToolExecutor;
  approvals: () => ApprovalManager;
  redactor: () => Redactor;
  stream: () => TranscriptStream;
  enqueueInteraction: (interaction: Interaction) => void;
}

/**
 * Owns the agent, provider, active model, reasoning-effort persistence, and
 * the task/direct-command entry points. Host and UI state are reached through
 * accessors so the runtime can be tested and replaced independently.
 */
export class AgentRuntime {
  private agent?: AgentEngine;
  private provider?: LLMProvider;
  private activeModel?: LlmModelConfig;
  private effortByModel: Record<string, EffortSetting> = {};
  private stateSave: Promise<void> = Promise.resolve();
  private abortController?: AbortController;
  private modePresetActive = false;

  constructor(private readonly deps: AgentRuntimeDeps) {}

  get model(): LlmModelConfig | undefined {
    return this.activeModel;
  }

  get modelEffort(): EffortSetting {
    return this.activeModel ? this.effortByModel[this.activeModel.id] ?? 'default' : 'default';
  }

  contextMessages(): ReturnType<AgentEngine['contextMessages']> {
    return this.agent?.contextMessages() ?? [];
  }

  clearContext(): void {
    this.agent?.clearContext();
  }

  restore(saved: OpshState): void {
    this.effortByModel = saved.effortByModel ?? {};
    this.activeModel = pickInitialModel(this.deps.config().llm, saved.activeModel);
  }

  async runPrompt(raw: string): Promise<void> {
    const state = this.deps.getState();
    const prompt = raw.trim();
    if (!prompt) return;
    if (state.taskRunning) {
      this.deps.error('A task is already running. Use /stop or Ctrl+C first.');
      return;
    }
    const target = state.targetHosts;
    if (target.length === 0) {
      this.deps.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent();
      this.requireProvider(agent);
    } catch (error) {
      this.deps.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.deps.stream().resetStreaming();
    const turnId = this.deps.stream().beginTurn();
    this.deps.addTranscript({
      id: this.deps.nextTranscriptId(),
      kind: 'user',
      text: this.deps.redactor().redact(prompt),
      at: Date.now(),
      turnId,
    });
    this.deps.update({
      taskRunning: true,
      scrollBack: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    try {
      const task = await agent.runTask({
        prompt,
        targetExpression: state.targetExpression,
        targetHosts: target,
        signal: controller.signal,
        onEvent: (event) => this.handleEvent(event),
      });
      this.deps.stream().setCurrentTask(task);
    } catch (error) {
      this.deps.error(this.deps.redactor().redact((error as Error).message));
    } finally {
      this.deps.stream().finishTurn();
      this.deps.update({ taskRunning: false });
      this.abortController = undefined;
    }
  }

  async runDirect(raw: string): Promise<void> {
    const state = this.deps.getState();
    if (state.taskRunning) {
      this.deps.error('A task is already running. Use /stop or Ctrl+C first.');
      return;
    }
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
      this.deps.error('Usage: /run [--sudo] [--timeout seconds] <command>');
      return;
    }
    if (state.targetHosts.length === 0) {
      this.deps.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent();
    } catch (error) {
      this.deps.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.deps.stream().resetStreaming();
    const turnId = this.deps.stream().beginTurn();
    const userItemId = this.deps.nextTranscriptId();
    this.deps.addTranscript({
      id: userItemId,
      kind: 'user',
      text: this.deps.redactor().redact(`/run ${sudo ? '--sudo ' : ''}${command}`),
      at: Date.now(),
      turnId,
    });
    this.deps.update({
      taskRunning: true,
      scrollBack: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    this.deps.stream().setDirectUserItem(userItemId);
    try {
      await agent.runDirectCommand({
        command,
        prompt: `/run ${command}`,
        targetExpression: state.targetExpression,
        targetHosts: state.targetHosts,
        ...(sudo ? { sudo: true } : {}),
        ...(timeout ? { timeout } : {}),
        signal: controller.signal,
        onEvent: (event) => this.handleEvent(event),
      });
    } catch (error) {
      this.deps.error(this.deps.redactor().redact((error as Error).message));
    } finally {
      this.deps.stream().setDirectUserItem(undefined);
      this.deps.stream().finishTurn();
      this.deps.update({ taskRunning: false });
      this.abortController = undefined;
    }
  }

  private handleEvent(event: AgentEvent): void {
    this.deps.stream().handleAgentEvent(event);
  }

  private approvalPolicy(): { confirmMultiHost: boolean; planFirst: boolean } {
    const state = this.deps.getState();
    const config = this.deps.config();
    const mode = state.approvalMode;
    if (mode === 'read-only') {
      const preset = APPROVAL_MODES['read-only'];
      return { confirmMultiHost: preset.confirmMultiHost, planFirst: preset.planFirst };
    }
    if (mode === 'yolo') return { confirmMultiHost: false, planFirst: false };
    if (this.modePresetActive && isApprovalMode(mode)) {
      const preset = APPROVAL_MODES[mode];
      return { confirmMultiHost: preset.confirmMultiHost, planFirst: preset.planFirst };
    }
    return {
      confirmMultiHost: config.approval.confirmMultiHost,
      planFirst: config.approval.planFirst,
    };
  }

  private async prepareTargetHosts(hosts: string[], signal: AbortSignal): Promise<void> {
    const config = this.deps.config();
    if (config.app.connectMode !== 'lazy' || signal.aborted) return;
    const manager = this.deps.manager();
    const pending = hosts.filter((name) => manager.status(name) === 'disconnected');
    if (pending.length === 0) return;
    const message = `Lazy connect: opening ${countLabel(pending.length, 'disconnected target host')}…`;
    if (this.deps.toast) this.deps.toast(message, 'info', 3000);
    else this.deps.notice(message);
    await Promise.allSettled(pending.map((name) => manager.connect(name)));
  }

  private async ensureAgent(): Promise<AgentEngine> {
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
      hosts: this.deps.hosts(),
      getStatus: (host) => this.deps.manager().status(host),
      maxToolIterations: config.app.maxToolIterations,
      maxTokens,
      temperature: config.llm.temperature,
      ...(toReasoningEffort(this.deps.getState().effort)
        ? { reasoningEffort: toReasoningEffort(this.deps.getState().effort)! }
        : {}),
      maxTokensPerTask: config.llm.maxTokensPerTask,
      maxCostUsd: config.llm.maxCostUsd,
      inputCostPerMTok: pricing.inputPerMTok,
      outputCostPerMTok: pricing.outputPerMTok,
      cacheReadCostPerMTok: pricing.cacheReadPerMTok,
      cacheWriteCostPerMTok: pricing.cacheWritePerMTok,
      confirmThreshold: config.app.confirmThreshold,
      ...this.approvalPolicy(),
      prepareHosts: (hosts, signal) => this.prepareTargetHosts(hosts, signal),
      tasksDir: tasksDir(),
      onEvent: (event) => this.handleEvent(event),
    });
    return this.agent;
  }

  private requireProvider(agent: AgentEngine): void {
    if (this.provider && agent.hasProvider()) return;
    if (!this.activeModel) {
      throw new Error('opsh: no AI model is selected. Add llm.models entries in config.yaml, then use /model <id>.');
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
      this.deps.error('Approval is locked to read-only by configuration. Edit approval.profile and restart to change it.');
      return;
    }
    if (state.taskRunning) {
      this.deps.error('Cannot change approval policy while a task is running. Stop it with /stop or Ctrl+C first.');
      return;
    }
    if (!isApprovalMode(arg)) {
      this.deps.error(
        `Unknown approval policy "${arg}". Use /policy to list ${Object.keys(APPROVAL_MODES).join(', ')}.`,
      );
      return;
    }
    if (arg === state.approvalMode) {
      this.deps.notice(`Approval policy is already ${arg}.`);
      return;
    }
    if (arg === 'trusted' || arg === 'yolo') {
      const yolo = arg === 'yolo';
      this.deps.enqueueInteraction({
        type: 'confirm',
        title: yolo ? 'Enable yolo approval policy?' : 'Enable trusted approval policy?',
        detail: yolo
          ? 'Every approval is automatic: destructive commands, file writes, plans, and multi-host targets run without prompts. SSH and sudo credentials still prompt when needed.'
          : 'Read-only and modifying commands will run without prompts. Destructive commands, writes, sudo, and SSH secrets still require approval.',
        action: 'set-mode',
        mode: arg,
      });
      return;
    }
    this.applyApprovalMode(arg);
  }

  applyApprovalMode(mode: ApprovalMode): void {
    if (this.deps.getState().approvalLocked) return;
    const preset = APPROVAL_MODES[mode];
    this.modePresetActive = true;
    this.deps.approvals().setProfile(preset.profile);
    this.agent?.setApprovalPolicy(preset.confirmMultiHost, preset.planFirst);
    this.deps.update({ approvalMode: mode });
    this.deps.notice(`Approval policy: ${mode}. ${preset.description}`, 'success');
  }

  async selectModel(id: string): Promise<void> {
    const state = this.deps.getState();
    const config = this.deps.config();
    if (state.taskRunning) {
      this.deps.error('Cannot switch models while a task is running.');
      return;
    }
    const model = findModel(config.llm, id);
    if (!model) {
      this.deps.error(`Unknown model "${id}". Use /model to list configured models.`);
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
    const effort = this.effortByModel[model.id] ?? 'default';
    this.agent?.setReasoningEffort(effort);
    this.deps.update({ modelId: model.id, modelLabel: modelDisplay(model), effort });
    await this.persistState();
    if (providerWarning) {
      this.deps.notice(`Active model: ${modelDisplay(model)}. ${providerWarning}`, 'warn');
    } else {
      this.deps.notice(
        `Active model: ${modelDisplay(model)}${effort === 'default' ? '' : ` (effort: ${effort})`}`,
        'success',
      );
    }
  }

  setEffort(value: string): void {
    const effort = value.toLowerCase();
    if (!isEffortSetting(effort)) {
      this.deps.error(`Unknown effort "${value}". Use /effort default, low, medium, or high.`);
      return;
    }
    if (this.deps.getState().taskRunning) {
      this.deps.error('Cannot change reasoning effort while a task is running. Stop it with /stop or Ctrl+C first.');
      return;
    }
    this.deps.update({ effort });
    this.agent?.setReasoningEffort(effort);
    if (this.activeModel) {
      this.effortByModel[this.activeModel.id] = effort;
      void this.persistState();
    }
    this.deps.notice(
      `Reasoning effort: ${effort}${effort === 'default' ? ' (provider default)' : ''}${
        this.activeModel ? ` (saved for ${this.activeModel.id})` : ''
      }.`,
      'success',
    );
  }

  private persistState(): Promise<void> {
    const save = this.stateSave.then(async () => {
      try {
        await saveState({
          ...(this.activeModel ? { activeModel: this.activeModel.id } : {}),
          ...(Object.keys(this.effortByModel).length > 0
            ? { effortByModel: { ...this.effortByModel } }
            : {}),
        });
      } catch (error) {
        this.deps.notice(`Could not persist session state: ${(error as Error).message}`, 'warn');
      }
    });
    this.stateSave = save;
    return save;
  }

  /** Abort a running task. */
  cancel(): void {
    this.abortController?.abort();
  }

  /** Wait for pending state writes. */
  async flush(): Promise<void> {
    await this.stateSave;
  }
}
