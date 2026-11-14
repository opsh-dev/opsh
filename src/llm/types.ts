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

export type LLMContentBlock = LLMTextBlock | LLMToolUseBlock | LLMToolResultBlock;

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
