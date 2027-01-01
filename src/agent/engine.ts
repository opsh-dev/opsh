import type { LLMMessage, LLMProvider, LLMToolUseBlock } from '../llm/types.js';
import type { ReasoningEffort } from '../llm/effort.js';
import type { ToolResult, ToolStreamEvent } from '../tools/executor.js';
import type { TaskRecord } from '../core/types.js';
import { processIdentity } from '../util/process.js';
import { runDirectCommand } from './direct.js';
import { ConversationContext } from './context.js';
import type { AgentRuntime } from './runtime.js';
import { runRunbook } from './runbookRunner.js';
import { runTask } from './runTask.js';
import { writeTaskFile } from './taskFile.js';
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
  readonly provider?: LLMProvider;
  currentTask?: TaskRecord;
  currentOnEvent?: (event: AgentEvent) => void;
  readonly inputCostPerMTok: number;
  readonly outputCostPerMTok: number;
  readonly cacheReadCostPerMTok: number;
  readonly cacheWriteCostPerMTok: number;
  readonly reasoningEffort?: ReasoningEffort;
  readOnly = false;
  /** Prompts waiting for the operator; overlapping waits count once. */
  private waits = 0;
  private waitingSince?: number;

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

  emit(event: AgentEvent): void {
    if (event.type === 'task-start') {
      this.options.hooks?.emit('task.started', { task: event.task });
    } else if (event.type === 'task-end') {
      this.options.hooks?.emit('task.ended', { task: event.task });
    }
    if (this.currentOnEvent) this.currentOnEvent(event);
    else this.options.onEvent?.(event);
  }

  /** Run `ask`, excluding the time the operator takes to answer from the task time. */
  async waitForOperator<T>(ask: () => Promise<T>): Promise<T> {
    const task = this.currentTask;
    if (!task) return ask();
    this.waits++;
    if (this.waitingSince === undefined) {
      this.waitingSince = Date.now();
      this.emit({ type: 'waiting', since: this.waitingSince, waitedMs: task.waitedMs ?? 0 });
    }
    try {
      return await ask();
    } finally {
      this.waits--;
      if (this.waits === 0) this.stopWaiting(task);
    }
  }

  private stopWaiting(task: TaskRecord, now = Date.now()): void {
    if (this.waitingSince === undefined) return;
    task.waitedMs = (task.waitedMs ?? 0) + Math.max(0, now - this.waitingSince);
    this.waitingSince = undefined;
    this.emit({ type: 'waiting', waitedMs: task.waitedMs });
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
  ): Promise<ToolResult> | ToolResult {
    return executeTool(this, toolUse, task, targetSet, run, signal);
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

  async checkpoint(task: TaskRecord): Promise<void> {
    const progress = { ...task, commandResults: [], toolCalls: [], owner: processIdentity() };
    await writeTaskFile(this.options.tasksDir, this.options.redactor.redactObject(progress));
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
    // A cancelled task can end before its open prompt settles.
    this.stopWaiting(task, Date.parse(task.endedAt));
    if (task.status === 'running') task.status = 'completed';
    this.options.approvals.resetTask(task.id);
    this.context.record(
      task,
      this.options.redactor,
      this.options.approvals.getMode(),
      messages,
    );
    try {
      await writeTaskFile(this.options.tasksDir, this.options.redactor.redactObject(task));
    } catch {
      // Task history is best effort; the audit log is the durable command record.
    }
    this.emit({ type: 'task-end', task });
    this.currentTask = undefined;
    this.currentOnEvent = undefined;
    return task;
  }
}
