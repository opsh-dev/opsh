import type { OpshConfig } from '../config/types.js';
import type { HookRegistry } from '../core/hooks.js';
import type { TargetRuntime } from '../core/targetRuntime.js';
import type { LlmModelConfig } from '../llm/config.js';
import { toReasoningEffort, type EffortSetting } from '../llm/effort.js';
import { modelPricing } from '../llm/registry.js';
import { retryConfigFor } from '../llm/retry.js';
import type { LLMProvider } from '../llm/types.js';
import type { ApprovalManager } from '../safety/approval.js';
import { APPROVAL_MODES, type ApprovalMode } from '../safety/modes.js';
import type { Redactor } from '../safety/redaction.js';
import type { ToolExecutor } from '../tools/executor.js';
import { tasksDir } from '../util/paths.js';
import { AgentEngine } from './engine.js';
import type { AgentEvent } from './types.js';

export interface EngineFactoryOptions {
  config: OpshConfig;
  executor: ToolExecutor;
  approvals: ApprovalManager;
  redactor: Redactor;
  targets: TargetRuntime;
  mode: ApprovalMode;
  /** Absent for direct commands and runbooks run without a configured model. */
  model?: LlmModelConfig;
  provider?: LLMProvider;
  effort?: EffortSetting;
  /** Window learned outside the configuration, used when the model has none. */
  contextWindow?: number;
  onEvent?: (event: AgentEvent) => void;
  hooks?: HookRegistry;
}

/**
 * Build an `AgentEngine` from configuration, one model, and one approval mode.
 * Headless runs and the daemon share it so both apply the same limits,
 * pricing, retry policy, and mode preset as the TUI.
 */
export function createEngine(options: EngineFactoryOptions): AgentEngine {
  const { config, model } = options;
  const pricing = modelPricing(model, config.llm);
  const maxTokens = Math.min(config.llm.maxTokens, model?.maxOutputTokens ?? config.llm.maxTokens);
  const contextWindow =
    model?.contextWindow && model.contextWindow > 0 ? model.contextWindow : options.contextWindow;
  const effort = toReasoningEffort(options.effort ?? 'default');
  const preset = APPROVAL_MODES[options.mode];
  options.approvals.setMode(options.mode);
  const engine = new AgentEngine({
    ...(options.provider ? { provider: options.provider } : {}),
    executor: options.executor,
    approvals: options.approvals,
    redactor: options.redactor,
    targets: options.targets,
    maxToolIterations: config.app.maxToolIterations,
    maxToolResultChars: config.app.maxToolResultChars,
    maxContextChars: config.app.maxContextChars,
    compactionKeepTokens: config.app.compactionKeepTokens,
    ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
    maxTokens,
    temperature: config.llm.temperature,
    ...(effort ? { reasoningEffort: effort } : {}),
    maxCostUsd: config.llm.maxCostUsd,
    llmRetry: retryConfigFor(model, config.llm),
    inputCostPerMTok: pricing.inputPerMTok,
    outputCostPerMTok: pricing.outputPerMTok,
    cacheReadCostPerMTok: pricing.cacheReadPerMTok,
    cacheWriteCostPerMTok: pricing.cacheWritePerMTok,
    confirmThreshold: config.app.confirmThreshold,
    confirmMultiHost: preset.multiHostConfirmation,
    planFirst: preset.planFirst,
    tasksDir: tasksDir(),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    ...(options.hooks ? { hooks: options.hooks } : {}),
  });
  engine.setApprovalPolicy(preset.multiHostConfirmation, preset.planFirst);
  return engine;
}
