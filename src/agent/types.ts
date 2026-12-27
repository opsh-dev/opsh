import type { HookRegistry } from '../core/hooks.js';
import type { Workspace } from '../core/workspace.js';
import type { PromptMention, TaskPlan, TaskRecord } from '../core/types.js';
import type { RunbookDocument } from './runbooks.js';
import type { LLMProvider } from '../llm/types.js';
import type { LLMFailureKind } from '../llm/errors.js';
import type { LlmRetryConfig } from '../llm/retry.js';
import type { ReasoningEffort } from '../llm/effort.js';
import type { ApprovalManager } from '../safety/approval.js';
import type { Redactor } from '../safety/redaction.js';
import type { TargetRuntime } from '../core/targetRuntime.js';
import type { ToolExecutor, ToolStreamEvent } from '../tools/executor.js';
import type { McpManager } from '../tools/mcp/manager.js';
import type { ToolCatalog } from '../tools/registry.js';
import type { ContextSources } from '../schema/context.js';

export type AgentEvent =
  | { type: 'task-start'; task: TaskRecord }
  | { type: 'task-checkpoint'; task: TaskRecord }
  | { type: 'assistant-text'; text: string }
  | { type: 'thinking-text'; text: string }
  | { type: 'tool-event'; event: ToolStreamEvent }
  | { type: 'plan'; plan: TaskPlan }
  | {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      /** Input tokens of this request, i.e. the current prompt context size. */
      contextTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  | { type: 'notice'; message: string }
  /** The task started (`since` is set) or stopped waiting for the operator. */
  | { type: 'waiting'; since?: number; waitedMs: number }
  | {
      type: 'llm-retry';
      provider: string;
      model: string;
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      retryAt: number;
      kind: LLMFailureKind;
      status?: number;
      message: string;
    }
  | { type: 'error'; message: string }
  | { type: 'task-end'; task: TaskRecord };

export interface AgentEngineOptions {
  provider?: LLMProvider;
  executor: ToolExecutor;
  approvals: ApprovalManager;
  redactor: Redactor;
  /** Session target inventory, connection status, and resolved profiles. */
  targets: TargetRuntime;
  /** Model/tool rounds per task; 0 disables the cap. */
  maxToolIterations: number;
  /** Aggregate characters of one tool result sent to the model. */
  maxToolResultChars?: number;
  /** Character budget for the in-task model message history when the model window is unknown. */
  maxContextChars?: number;
  /** Recent tokens kept verbatim beside a compaction checkpoint. */
  compactionKeepTokens?: number;
  /** Total model context window in tokens, when known. Enables token-aware compaction. */
  contextWindow?: number;
  maxTokens: number;
  temperature: number;
  llmRetry?: LlmRetryConfig;
  reasoningEffort?: ReasoningEffort;
  /** Cumulative task cost cap; 0 disables it. */
  maxCostUsd: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  cacheReadCostPerMTok: number;
  cacheWriteCostPerMTok: number;
  tasksDir: string;
  /** Override user config directory for AGENTS.md/skills (tests). */
  userConfigDir?: string;
  onEvent?: (event: AgentEvent) => void;
  /** Internal observer hooks; they never alter task execution. */
  hooks?: HookRegistry;
  /** MCP servers configured for this workspace, if any. */
  mcp?: McpManager;
}

export interface RunTaskOptions {
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  /** Local workspace for local-only tools; absent keeps the task remote-only. */
  workspace?: Workspace;
  /** Workspace files and folders referenced by the prompt. */
  mentions?: PromptMention[];
  /** Internal: context sources loaded for this task by `runTask`. */
  contextSources?: ContextSources;
  /** Internal: built-ins plus dynamic tools available for this task. */
  toolCatalog?: ToolCatalog;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

export interface DirectCommandOptions {
  command: string;
  prompt?: string;
  targetExpression: string;
  targetHosts: string[];
  sudo?: boolean;
  timeout?: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

export interface RunbookRunOptions {
  runbook: RunbookDocument;
  /** Resolved non-secret variable values, including defaults. */
  variables: Record<string, string>;
  /** Resolved secret variable values, kept separate and masked in all output. */
  secretVariables?: Record<string, string>;
  targetExpression: string;
  targetHosts: string[];
  /** Hosts of the target that an earlier rollout finished; they are not touched again. */
  completedHosts?: string[];
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  /** Ask for a whole-runbook preview before executing any step. */
  confirmRunbook?: boolean;
}
