import type { LLMMessage, LLMProvider, LLMToolUseBlock } from '../llm/types.js';
import type { ReasoningEffort } from '../llm/effort.js';
import type { TaskRecord } from '../core/types.js';
import type { ToolResult } from '../tools/executor.js';
import type { AgentEngineOptions, AgentEvent, RunTaskOptions } from './types.js';

/** Shared state exposed by `AgentEngine` to the task and tool modules. */
export interface AgentRuntime {
  readonly options: AgentEngineOptions;
  contextMessages(): LLMMessage[];
  readonly provider?: LLMProvider;
  currentTask?: TaskRecord;
  currentOnEvent?: (event: AgentEvent) => void;
  readonly inputCostPerMTok: number;
  readonly outputCostPerMTok: number;
  readonly cacheReadCostPerMTok: number;
  readonly cacheWriteCostPerMTok: number;
  readonly reasoningEffort?: ReasoningEffort;
  readOnly: boolean;
  emit(event: AgentEvent): void;
  /** Save a running task, without its command output, so that its progress survives a crash. */
  checkpoint(task: TaskRecord): Promise<void>;
  finish(
    task: TaskRecord,
    signal: AbortSignal,
    originalSignal: AbortSignal | undefined,
    onAbort: () => void,
    messages?: readonly LLMMessage[],
  ): Promise<TaskRecord>;
  executeTool(
    toolUse: LLMToolUseBlock,
    task: TaskRecord,
    targetSet: Set<string>,
    run: RunTaskOptions,
    signal: AbortSignal,
  ): Promise<ToolResult> | ToolResult;
}
