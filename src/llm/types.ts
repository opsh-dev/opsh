import type { ReasoningEffort } from './effort.js';

import type { LLMContentBlock, LLMMessage } from '../schema/llm.js';

export type {
  LLMContentBlock,
  LLMMessage,
  LLMRedactedThinkingBlock,
  LLMTextBlock,
  LLMThinkingBlock,
  LLMToolResultBlock,
  LLMToolUseBlock,
} from '../schema/llm.js';

export interface LLMToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface LLMUsage {
  /** Total input tokens, including cached input where the provider reports it. */
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from a provider cache (a subset of inputTokens). */
  cacheReadTokens?: number;
  /** Input tokens written to a provider cache (a subset of inputTokens). */
  cacheWriteTokens?: number;
  /** Output tokens spent on reasoning, when the provider reports them separately. */
  reasoningTokens?: number;
  /** Provider-reported cost, when available (for example OpenRouter). */
  costUsd?: number;
}

export interface LLMRequest {
  system: string;
  messages: LLMMessage[];
  tools: LLMToolDefinition[];
  maxTokens: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
}

export type LLMStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'thinking-delta'; text: string };

export interface LLMResponse {
  content: LLMContentBlock[];
  stopReason: string | null;
  usage: LLMUsage;
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  stream(request: LLMRequest, onEvent: (event: LLMStreamEvent) => void, signal?: AbortSignal): Promise<LLMResponse>;
}
