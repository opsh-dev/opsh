import type { LlmModelConfig } from '../llm/config.js';
import { createProvider, modelPricing, pickInitialModel } from '../llm/registry.js';
import { retryConfigFor } from '../llm/retry.js';
import { toReasoningEffort, type EffortSetting } from '../llm/effort.js';
import type { ApprovalDecision, ApprovalRequest, Approver, TaskRecord } from '../core/types.js';
import { APPROVAL_MODES, type ApprovalMode } from '../safety/modes.js';
import { tasksDir } from '../util/paths.js';
import { UserError } from '../util/errors.js';
import { SessionStore, type SessionFile } from './session.js';
import { AgentEngine } from './engine.js';
import type { AgentEvent } from './types.js';
import type { Services } from './services.js';

/** Explicit, non-interactive consent. Anything not granted is denied, never prompted. */
export interface HeadlessApprovalOptions {
  allowModifying: boolean;
  allowDestructive: boolean;
  allowPlan: boolean;
  /** Approve reads of private keys, credentials, and process secrets. */
  allowSensitiveRead?: boolean;
}

/**
 * Answers approval requests from flags instead of a terminal. Denials are
 * ordinary decisions, so the model sees a blocked tool result and can adapt.
 */
export class HeadlessApprover implements Approver {
  constructor(private readonly allow: HeadlessApprovalOptions) {}

  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    switch (request.kind) {
      case 'question':
        return {
          approved: true,
          source: 'auto',
          answer: request.options?.[0] ?? 'No interactive user is available.',
        };
      case 'plan':
      case 'multi-host':
      case 'runbook':
        return this.decide(this.allow.allowPlan);
      case 'read-file':
      case 'local-read':
      case 'local-write':
      case 'local-delete':
      case 'local-move':
      case 'local-mkdir':
      case 'local-exec':
      case 'transfer':
        return this.decide(false);
      case 'write-file':
        return this.decide(
          request.risk === 'destructive'
            ? this.allow.allowDestructive
            : this.allow.allowModifying,
        );
      case 'sudo':
        return this.decide(false);
      case 'command': {
        const risk = request.risk ?? 'modifying';
        if (risk === 'read-only') {
          // A proven read-only command that touches a private key or account
          // database still needs the sensitive-read grant.
          return request.capabilities?.includes('fs.read.sensitive')
            ? this.decide(this.allow.allowSensitiveRead ?? false)
            : { approved: true, source: 'auto' };
        }
        if (risk === 'destructive') return this.decide(this.allow.allowDestructive);
        return this.decide(this.allow.allowModifying);
      }
      default:
        // Unknown request kinds must never be approved by omission.
        return this.decide(false);
    }
  }

  private decide(allowed: boolean): ApprovalDecision {
    return allowed ? { approved: true, source: 'user' } : { approved: false, source: 'policy' };
  }
}

export interface HeadlessRunOptions {
  services: Services;
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  mode: ApprovalMode;
  signal: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  model?: LlmModelConfig;
  sessionId?: string;
  effort?: EffortSetting;
}

export interface HeadlessRunResult {
  task: TaskRecord;
  model: LlmModelConfig;
}

/**
 * Run one task with no terminal. It uses the same `AgentEngine`, executor, and
 * approval policy as the TUI; only the frontend and approver differ.
 */
export async function runHeadless(options: HeadlessRunOptions): Promise<HeadlessRunResult> {
  const { services } = options;
  const config = services.config;
  const model = options.model ?? pickInitialModel(config.llm, services.savedState.activeModel);
  if (!model) {
    throw new UserError(
      'opsh: no AI model is configured. Add llm.models to config.yaml or use "opsh models use <id>".',
    );
  }
  const provider = createProvider(model, config.llm);
  const pricing = modelPricing(model, config.llm);
  const maxTokens = Math.min(config.llm.maxTokens, model.maxOutputTokens ?? config.llm.maxTokens);
  const preset = APPROVAL_MODES[options.mode];
  services.approvals.setMode(options.mode);

  let session: SessionFile | undefined;
  if (options.sessionId) {
    session = await new SessionStore().load(options.sessionId);
    if (!session) throw new UserError(`opsh: session "${options.sessionId}" was not found.`);
  }

  const engine = new AgentEngine({
    provider,
    executor: services.executor,
    approvals: services.approvals,
    redactor: services.redactor,
    hosts: services.hostConfigs,
    getStatus: (host) => services.manager.status(host),
    maxToolIterations: config.app.maxToolIterations,
    maxToolResultChars: config.app.maxToolResultChars,
    maxContextChars: config.app.maxContextChars,
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    maxTokens,
    temperature: config.llm.temperature,
    ...(toReasoningEffort(options.effort ?? 'default')
      ? { reasoningEffort: toReasoningEffort(options.effort ?? 'default')! }
      : {}),
    maxTokensPerTask: config.llm.maxTokensPerTask,
    maxCostUsd: config.llm.maxCostUsd,
    llmRetry: retryConfigFor(model, config.llm),
    inputCostPerMTok: pricing.inputPerMTok,
    outputCostPerMTok: pricing.outputPerMTok,
    cacheReadCostPerMTok: pricing.cacheReadPerMTok,
    cacheWriteCostPerMTok: pricing.cacheWritePerMTok,
    confirmThreshold: config.app.confirmThreshold,
    confirmMultiHost: preset.multiHostConfirmation,
    planFirst: preset.planFirst,
    prepareHosts: async (hosts) => {
      const pending = hosts.filter((name) => services.manager.status(name) !== 'connected');
      if (pending.length === 0) return;
      await Promise.allSettled(pending.map((name) => services.manager.connect(name)));
    },
    detectTargets: (hosts, context, signal) => services.detectTargets(hosts, context, signal),
    tasksDir: tasksDir(),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
  engine.setApprovalPolicy(preset.multiHostConfirmation, preset.planFirst);
  if (session) engine.restoreContext(session.context);

  const task = await engine.runTask({
    prompt: options.prompt,
    targetExpression: options.targetExpression,
    targetHosts: options.targetHosts,
    signal: options.signal,
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
  return { task, model };
}
