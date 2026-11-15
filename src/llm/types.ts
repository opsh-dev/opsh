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
}

export interface LLMToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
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
  inputTokens: number;
  outputTokens: number;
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
