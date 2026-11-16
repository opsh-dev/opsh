import type { ReasoningEffort } from './effort.js';

export interface LLMTextBlock {
  type: 'text';
  text: string;
}

export interface LLMToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Provider opaque signature (Gemini thought signatures) preserved across turns. */
  thought_signature?: string;
}

export interface LLMToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  /** Tool name, needed by protocols (notably Gemini) that correlate by name. */
  tool_name?: string;
  content: string;
  is_error?: boolean;
}

/** Anthropic-style reasoning block. Signatures must be preserved across turns. */
export interface LLMThinkingBlock {
  type: 'thinking';
  thinking: string;
  signature: string;
}

/** Anthropic redacted reasoning block; the payload is opaque and must be preserved. */
export interface LLMRedactedThinkingBlock {
  type: 'redacted_thinking';
  data: string;
}

export type LLMContentBlock =
  | LLMTextBlock
  | LLMToolUseBlock
  | LLMToolResultBlock
  | LLMThinkingBlock
  | LLMRedactedThinkingBlock;

export interface LLMMessage {
  role: 'user' | 'assistant';
  content: LLMContentBlock[];
}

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
