import fs from 'node:fs/promises';
import path from 'node:path';
import type { LLMMessage, LLMProvider, LLMToolUseBlock } from '../llm/types.js';
import type { LlmRetryConfig } from '../llm/retry.js';
import { toReasoningEffort, type EffortSetting, type ReasoningEffort } from '../llm/effort.js';
import type { ToolResult, ToolStreamEvent } from '../tools/executor.js';
import type { TaskRecord } from '../core/types.js';
import { runDirectCommand } from './direct.js';
import { ConversationContext } from './context.js';
import type { AgentRuntime } from './runtime.js';
import { runRunbook } from './runbookRunner.js';
import { runTask } from './runTask.js';
import { executeTool } from './tools.js';
import type {
  AgentEngineOptions,
  AgentEvent,
  DirectCommandOptions,
  RunbookRunOptions,
  RunTaskOptions,
} from './types.js';

export type {
  AgentEngineOptions,
  AgentEvent,
  DirectCommandOptions,
  RunbookRunOptions,
  RunTaskOptions,
} from './types.js';

/**
 * Public agent facade. The task loop, direct-command path, tool dispatch, and
 * system prompt live in `agent/`; this class owns the provider, context, cost
 * accounting, and task persistence.
 */
export class AgentEngine implements AgentRuntime {
  readonly options: AgentEngineOptions;
  private readonly context = new ConversationContext();
  provider?: LLMProvider;
  currentTask?: TaskRecord;
  currentOnEvent?: (event: AgentEvent) => void;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  cacheReadCostPerMTok: number;
  cacheWriteCostPerMTok: number;
  reasoningEffort?: ReasoningEffort;
  readOnly = false;

  constructor(options: AgentEngineOptions) {
    this.options = options;
    this.provider = options.provider;
    this.inputCostPerMTok = options.inputCostPerMTok;
    this.outputCostPerMTok = options.outputCostPerMTok;
    this.cacheReadCostPerMTok = options.cacheReadCostPerMTok;
    this.cacheWriteCostPerMTok = options.cacheWriteCostPerMTok;
    this.reasoningEffort = options.reasoningEffort;
    this.options.executor.setEventHandlers({
      onEvent: (event) => this.toolEvent(event),
      onCommandResult: (result) => {
        this.currentTask?.commandResults.push(result);
        if (this.currentTask) this.emit({ type: 'task-checkpoint', task: this.currentTask });
      },
    });
  }

  setProvider(provider: LLMProvider): void {
    this.provider = provider;
  }

  clearProvider(): void {
    this.provider = undefined;
  }

  /** Refresh limits after a model switch; `contextWindow` is undefined for unknown windows. */
  setModelLimits(contextWindow: number | undefined, maxTokens: number): void {
    this.options.maxTokens = maxTokens;
    if (contextWindow === undefined) delete this.options.contextWindow;
    else this.options.contextWindow = contextWindow;
  }

  setPricing(
    inputPerMTok: number,
    outputPerMTok: number,
    cacheReadPerMTok = inputPerMTok,
    cacheWritePerMTok = inputPerMTok,
  ): void {
    this.inputCostPerMTok = inputPerMTok;
    this.outputCostPerMTok = outputPerMTok;
    this.cacheReadCostPerMTok = cacheReadPerMTok;
    this.cacheWriteCostPerMTok = cacheWritePerMTok;
  }

  setApprovalPolicy(confirmMultiHost: boolean, planFirst: boolean): void {
    this.options.confirmMultiHost = confirmMultiHost;
    this.options.planFirst = planFirst;
  }

  setLlmRetry(config: LlmRetryConfig): void {
    this.options.llmRetry = config;
  }

  setReasoningEffort(effort: EffortSetting): void {
    this.reasoningEffort = toReasoningEffort(effort);
  }

  /** Messages retained for cross-task context; the active session persists them. */
  contextMessages(): LLMMessage[] {
    return this.context.messages();
  }

  contextView(): ReturnType<ConversationContext['view']> {
    return this.context.view();
  }

  contextSnapshot(): ReturnType<ConversationContext['snapshot']> {
    return this.context.snapshot();
  }

  restoreContext(snapshot: ReturnType<ConversationContext['snapshot']>): void {
    this.context.restore(snapshot);
  }

  /** Clear the cross-task context without touching transcripts or task files. */
  clearContext(): void {
    this.context.clear();
  }

  hasProvider(): boolean {
    return this.provider !== undefined;
  }

  emit(event: AgentEvent): void {
    if (event.type === 'task-start') {
      this.options.hooks?.emit('task.started', { task: event.task });
    } else if (event.type === 'task-end') {
      this.options.hooks?.emit('task.ended', { task: event.task });
    }
    if (this.currentOnEvent) this.currentOnEvent(event);
    else this.options.onEvent?.(event);
  }

  runTask(run: RunTaskOptions): Promise<TaskRecord> {
    return runTask(this, run);
  }

  runDirectCommand(run: DirectCommandOptions): Promise<TaskRecord> {
    return runDirectCommand(this, run);
  }

  runRunbook(run: RunbookRunOptions): Promise<TaskRecord> {
    return runRunbook(this, run);
  }

  executeTool(
    toolUse: LLMToolUseBlock,
    task: TaskRecord,
    targetSet: Set<string>,
    run: RunTaskOptions,
    signal: AbortSignal,
    planApproved = false,
  ): Promise<ToolResult> | ToolResult {
    return executeTool(this, toolUse, task, targetSet, run, signal, planApproved);
  }

  private toolEvent(event: ToolStreamEvent): void {
    if (event.type === 'tool-start' && this.currentTask?.activity) {
      const marker = event.callId
        ? this.currentTask.activity.find(
            (step) => step.kind === 'tool' && step.callId === event.callId,
          )
        : this.currentTask.activity.find(
            (step) => step.kind === 'tool' && step.label === undefined,
          );
      if (marker?.kind === 'tool') marker.label = event.summary;
    }
    this.emit({ type: 'tool-event', event });
    if (event.type === 'plan') this.emit({ type: 'plan', plan: event.plan });
  }

  async finish(
    task: TaskRecord,
    signal: AbortSignal,
    originalSignal: AbortSignal | undefined,
    onAbort: () => void,
    messages?: readonly LLMMessage[],
  ): Promise<TaskRecord> {
    void signal;
    originalSignal?.removeEventListener('abort', onAbort);
    task.endedAt = task.endedAt ?? new Date().toISOString();
    if (task.status === 'running') task.status = 'completed';
    this.options.approvals.resetTask(task.id);
    this.context.record(
      task,
      this.options.redactor,
      this.options.approvals.getMode(),
      messages,
    );
    try {
      await fs.mkdir(this.options.tasksDir, { recursive: true });
      await fs.writeFile(
        path.join(this.options.tasksDir, `${task.id}.json`),
        JSON.stringify(this.options.redactor.redactObject(task), null, 2),
        { mode: 0o600 },
      );
    } catch {
      // Task history is best effort; the audit log is the durable command record.
    }
    this.emit({ type: 'task-end', task });
    this.currentTask = undefined;
    this.currentOnEvent = undefined;
    return task;
  }
}
