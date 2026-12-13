import type { LlmModelConfig } from '../llm/config.js';
import { createProvider, pickInitialModel } from '../llm/registry.js';
import type { EffortSetting } from '../llm/effort.js';
import type { ApprovalDecision, ApprovalRequest, Approver, TaskRecord } from '../core/types.js';
import type { ApprovalMode } from '../safety/modes.js';
import { UserError } from '../util/errors.js';
import { SessionStore, type SessionFile } from './session.js';
import { createEngine } from './engineFactory.js';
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

  let session: SessionFile | undefined;
  if (options.sessionId) {
    session = await new SessionStore().load(options.sessionId);
    if (!session) throw new UserError(`opsh: session "${options.sessionId}" was not found.`);
  }

  const engine = createEngine({
    config,
    executor: services.executor,
    approvals: services.approvals,
    redactor: services.redactor,
    targets: services.targets,
    mode: options.mode,
    model,
    provider,
    ...(options.effort ? { effort: options.effort } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  });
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
