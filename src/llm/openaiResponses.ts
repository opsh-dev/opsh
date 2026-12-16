import type { LlmModelConfig } from './config.js';
import {
  debugLog,
  openAIEndpoint,
  openAIHeaders,
  payloadFailure,
  postAndRead,
  requestLimits,
  type PayloadError,
} from './http.js';
import { parseToolArguments, ResponseBuilder } from './stream.js';
import { credentialFor } from './credentials.js';
import { providerMeta } from './providerMeta.js';
import { resolveModel } from './presets.js';
import type {
  LLMContentBlock,
  LLMMessage,
  LLMProvider,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMUsage,
} from './types.js';

interface ResponsesUsage {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number };
  cost?: number;
}

interface ResponsesOutputItem {
  type?: string;
  role?: string;
  content?: Array<{ type?: string; text?: string }>;
  call_id?: string;
  id?: string;
  name?: string;
  arguments?: string;
  summary?: Array<{ type?: string; text?: string }>;
}

interface ResponsesBody {
  output?: ResponsesOutputItem[];
  usage?: ResponsesUsage;
  status?: string;
  incomplete_details?: { reason?: string };
  error?: PayloadError;
}

interface ResponsesStreamEvent {
  type: string;
  delta?: string;
  item?: ResponsesOutputItem;
  response?: ResponsesBody;
  error?: PayloadError;
}

function toResponsesInput(messages: LLMMessage[]): unknown[] {
  const out: unknown[] = [];
  for (const message of messages) {
    if (message.role === 'assistant') {
      const text = message.content
        .filter((block): block is Extract<LLMContentBlock, { type: 'text' }> => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
      if (text) out.push({ role: 'assistant', content: text });
      for (const block of message.content) {
        if (block.type === 'tool_use') {
          out.push({
            type: 'function_call',
            call_id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input),
          });
        }
      }
      continue;
    }

    const texts: string[] = [];
    for (const block of message.content) {
      if (block.type === 'text') texts.push(block.text);
      else if (block.type === 'tool_result') {
        out.push({ type: 'function_call_output', call_id: block.tool_use_id, output: block.content });
      }
    }
    if (texts.length > 0) out.push({ role: 'user', content: texts.join('\n') });
  }
  return out;
}

function usageOf(usage: ResponsesUsage | undefined): LLMUsage | undefined {
  if (!usage) return undefined;
  const result: LLMUsage = {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
  };
  const cached = usage.input_tokens_details?.cached_tokens;
  if (cached !== undefined) result.cacheReadTokens = cached;
  const reasoning = usage.output_tokens_details?.reasoning_tokens;
  if (reasoning !== undefined) result.reasoningTokens = reasoning;
  if (typeof usage.cost === 'number') result.costUsd = usage.cost;
  return result;
}

function addItems(builder: ResponseBuilder, items: readonly ResponsesOutputItem[]): void {
  for (const item of items) {
    if (item.type === 'function_call' && item.name) {
      builder.addTool(item.call_id ?? item.id, item.name, parseToolArguments(item.arguments));
    } else if (item.type === 'message') {
      for (const part of item.content ?? []) {
        if (part.type === 'output_text') builder.addText(part.text);
      }
    } else if (item.type === 'reasoning') {
      for (const part of item.summary ?? []) builder.addThinking(part.text);
    }
  }
}

export class OpenAIResponsesProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  private readonly config: LlmModelConfig;
  private readonly endpoint: string;
  private readonly headers: Record<string, string>;

  constructor(config: LlmModelConfig) {
    this.config = resolveModel(config);
    this.name = this.config.provider;
    this.model = this.config.model;
    this.endpoint = openAIEndpoint(this.config, 'openai-responses', '/responses');
    const env = this.config.apiKeyEnv ?? providerMeta('openai-responses').defaultKeyEnv ?? 'OPENAI_API_KEY';
    const key = credentialFor(env);
    if (!key) {
      throw new Error(
        `opsh: model "${this.config.id}" needs an OpenAI API key. Set ${env} in the environment, or choose the provider in /models to store a key.`,
      );
    }
    this.headers = openAIHeaders(this.config, key);
  }

  async stream(
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    const { maxTokens, temperature } = requestLimits(this.config, request);
    const body: Record<string, unknown> = {
      model: this.model,
      instructions: request.system,
      input: toResponsesInput(request.messages),
      max_output_tokens: maxTokens,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(request.reasoningEffort ? { reasoning: { effort: request.reasoningEffort } } : {}),
      stream: true,
      store: false,
    };
    if (request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema,
      }));
      body.tool_choice = 'auto';
    }

    debugLog('request', {
      provider: this.name,
      model: this.model,
      tools: request.tools.length,
      maxTokens,
      stream: true,
    });

    const endpoint = {
      provider: this.name,
      model: this.model,
      url: this.endpoint,
      headers: this.headers,
      config: this.config,
    };
    const builder = new ResponseBuilder(onEvent);
    let usage: LLMUsage | undefined;
    let stopReason: string | null = null;
    await postAndRead<ResponsesBody & ResponsesStreamEvent>(
      endpoint,
      body,
      {
        onJson: (json) => {
          if (json.error || json.status === 'failed') {
            throw payloadFailure(
              endpoint,
              json.error ?? { message: 'OpenAI Responses request failed' },
              JSON.stringify(json),
            );
          }
          addItems(builder, json.output ?? []);
          usage = usageOf(json.usage);
          stopReason = json.incomplete_details?.reason ?? json.status ?? null;
        },
        onEvent: (event, raw) => {
          switch (event.type) {
            case 'response.output_text.delta':
              builder.addText(event.delta);
              return false;
            case 'response.reasoning_summary_text.delta':
            case 'response.reasoning_text.delta':
              builder.addThinking(event.delta);
              return false;
            case 'response.output_item.done':
              // Text and reasoning already arrived as deltas; take only calls.
              if (event.item?.type === 'function_call') addItems(builder, [event.item]);
              return false;
            case 'response.completed':
            case 'response.incomplete': {
              const { response } = event;
              usage = usageOf(response?.usage);
              // A fallback for calls that had no output_item.done event.
              addItems(
                builder,
                (response?.output ?? []).filter((item) => item.type === 'function_call'),
              );
              stopReason =
                event.type === 'response.incomplete'
                  ? response?.incomplete_details?.reason ?? 'incomplete'
                  : response?.status ?? null;
              return true;
            }
            case 'response.failed':
            case 'error':
              throw payloadFailure(
                endpoint,
                event.error ?? event.response?.error ?? { message: event.type },
                raw,
              );
            default:
              return false;
          }
        },
      },
      signal,
    );
    return builder.finish(stopReason, usage);
  }
}
