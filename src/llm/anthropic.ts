import { Anthropic } from '@anthropic-ai/sdk';
import type { LlmModelConfig } from '../config/types.js';
import { anthropicEffortParams } from './effort.js';
import type {
  LLMContentBlock,
  LLMMessage,
  LLMProvider,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
} from './types.js';

function contentToAnthropic(content: LLMContentBlock[]): Anthropic.ContentBlockParam[] {
  return content.map((block): Anthropic.ContentBlockParam => {
    if (block.type === 'text') return { type: 'text', text: block.text };
    if (block.type === 'tool_use') {
      return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
    }
    if (block.type === 'thinking') {
      return { type: 'thinking', thinking: block.thinking, signature: block.signature };
    }
    if (block.type === 'redacted_thinking') {
      return { type: 'redacted_thinking', data: block.data };
    }
    return {
      type: 'tool_result',
      tool_use_id: block.tool_use_id,
      content: block.content,
      ...(block.is_error ? { is_error: true } : {}),
    };
  });
}

function messagesToAnthropic(messages: LLMMessage[]): Anthropic.MessageParam[] {
  return messages.map((message) => ({
    role: message.role,
    content: contentToAnthropic(message.content),
  }));
}

export class AnthropicProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly config: LlmModelConfig) {
    this.name = config.provider;
    this.model = config.model;
    const env = config.apiKeyEnv ?? 'ANTHROPIC_API_KEY';
    const apiKey = process.env[env] ?? (env !== 'ANTHROPIC_API_KEY' ? process.env.ANTHROPIC_API_KEY : undefined);
    if (!apiKey) {
      throw new Error(
        `opsh: model "${config.id}" needs an Anthropic API key in environment variable ${env} (or ANTHROPIC_API_KEY). opsh never writes API keys to disk.`,
      );
    }
    this.client = new Anthropic({
      apiKey,
      ...(config.baseURL ? { baseURL: config.baseURL } : {}),
    });
  }

  async stream(
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    try {
      const stream = this.client.messages.stream(
        {
          model: this.model,
          max_tokens: request.maxTokens,
          system: request.system,
          messages: messagesToAnthropic(request.messages),
          tools: request.tools as unknown as Anthropic.Tool[],
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...anthropicEffortParams(request.reasoningEffort),
        },
        signal ? { signal } : undefined,
      );
      stream.on('text', (delta) => onEvent({ type: 'text-delta', text: delta }));
      stream.on('thinking', (delta) => onEvent({ type: 'thinking-delta', text: delta }));
      const message = await stream.finalMessage();
      const content: LLMContentBlock[] = [];
      for (const block of message.content) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text });
        else if (block.type === 'tool_use') {
          content.push({
            type: 'tool_use',
            id: block.id,
            name: block.name,
            input: block.input as Record<string, unknown>,
          });
        } else if (block.type === 'thinking') {
          content.push({ type: 'thinking', thinking: block.thinking, signature: block.signature });
        } else if (block.type === 'redacted_thinking') {
          content.push({ type: 'redacted_thinking', data: block.data });
        }
      }
      return {
        content,
        stopReason: message.stop_reason ?? null,
        usage: {
          inputTokens: message.usage.input_tokens ?? 0,
          outputTokens: message.usage.output_tokens ?? 0,
        },
      };
    } catch (error) {
      if (signal?.aborted) throw new Error('opsh: LLM request cancelled');
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`opsh: Anthropic request failed (${this.model}): ${message}`);
    }
  }
}
