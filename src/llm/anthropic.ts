import { Anthropic } from '@anthropic-ai/sdk';
import type { LlmConfig } from '../config/types.js';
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
  readonly name = 'anthropic';
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly config: LlmConfig) {
    this.model = config.model;
    if (!this.model) {
      throw new Error(
        'opsh: no LLM model configured. Set llm.model in config.yaml (or a project opsh.yaml); model names are configuration-driven.',
      );
    }
    const apiKey = process.env[config.apiKeyEnv] ?? (config.apiKeyEnv !== 'ANTHROPIC_API_KEY' ? process.env.ANTHROPIC_API_KEY : undefined);
    if (!apiKey) {
      throw new Error(
        `opsh: no Anthropic API key found. Set ${config.apiKeyEnv} (or ANTHROPIC_API_KEY) in the environment. opsh never writes API keys to disk.`,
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
