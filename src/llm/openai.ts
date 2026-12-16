import type { LlmModelConfig } from './config.js';
import { openAIEffortBody } from './effort.js';
import {
  debugLog,
  openAIEndpoint,
  openAIHeaders,
  payloadFailure,
  postAndRead,
  requestLimits,
  type PayloadError,
} from './http.js';
import { parseToolArguments } from './stream.js';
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

type OpenAIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string | Record<string, unknown> };
}

interface OpenAIReasoningFields {
  reasoning_content?: string | null;
  reasoning?: string | null;
}

interface OpenAIUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface OpenAIToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string | Record<string, unknown> };
}

interface OpenAIAnswer extends OpenAIReasoningFields {
  content?: string | Array<{ type?: string; text?: string }> | null;
  tool_calls?: OpenAIToolCallDelta[] | null;
}

/** A stream chunk carries `delta`; a complete JSON answer carries `message`. */
interface OpenAIChunk {
  choices?: Array<{ delta?: OpenAIAnswer; message?: OpenAIAnswer; finish_reason?: string | null }>;
  usage?: OpenAIUsage | null;
  error?: PayloadError | string;
}

interface OpenAIToolDelta {
  id: string;
  name: string;
  arguments: string;
}

function textOf(content: string | Array<{ type?: string; text?: string }> | null | undefined): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => part.text ?? '').join('');
  return '';
}

/**
 * vLLM, DeepSeek, Ollama, and similar servers expose reasoning as a separate
 * string field. OpenAI reasoning models may omit it entirely and only return
 * summaries through other APIs.
 */
function reasoningOf(fields: OpenAIReasoningFields | undefined): string {
  if (!fields) return '';
  if (typeof fields.reasoning_content === 'string') return fields.reasoning_content;
  if (typeof fields.reasoning === 'string') return fields.reasoning;
  return '';
}

function toOpenAIMessages(system: string, messages: LLMMessage[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [{ role: 'system', content: system }];
  for (const message of messages) {
    if (message.role === 'assistant') {
      const text = message.content
        .filter((block): block is Extract<LLMContentBlock, { type: 'text' }> => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
      const toolCalls: OpenAIToolCall[] = message.content
        .filter((block): block is Extract<LLMContentBlock, { type: 'tool_use' }> => block.type === 'tool_use')
        .map((block) => ({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input) },
        }));
      out.push({
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }

    const texts: string[] = [];
    for (const block of message.content) {
      if (block.type === 'text') texts.push(block.text);
      else if (block.type === 'tool_result') {
        out.push({ role: 'tool', tool_call_id: block.tool_use_id, content: block.content });
      }
    }
    if (texts.length > 0) out.push({ role: 'user', content: texts.join('\n') });
  }
  return out;
}

function approximateUsage(request: LLMRequest, text: string): LLMUsage {
  return {
    inputTokens: Math.max(1, Math.ceil(JSON.stringify({ system: request.system, messages: request.messages, tools: request.tools }).length / 4)),
    outputTokens: Math.max(1, Math.ceil(text.length / 4)),
  };
}

function usageOf(usage: OpenAIUsage): LLMUsage {
  const result: LLMUsage = {
    inputTokens: usage.prompt_tokens ?? 0,
    outputTokens: usage.completion_tokens ?? 0,
  };
  const cached = usage.prompt_tokens_details?.cached_tokens;
  if (cached !== undefined) result.cacheReadTokens = cached;
  const reasoning = usage.completion_tokens_details?.reasoning_tokens;
  if (reasoning !== undefined) result.reasoningTokens = reasoning;
  if (typeof usage.cost === 'number') result.costUsd = usage.cost;
  return result;
}

function apiKeyFor(model: LlmModelConfig): string | undefined {
  const env =
    model.apiKeyEnv ??
    (model.provider === 'openai' ? providerMeta('openai').defaultKeyEnv : undefined);
  if (!env) return undefined;
  const key = credentialFor(env);
  if (!key) {
    throw new Error(
      `opsh: model "${model.id}" needs an API key. Set ${env} in the environment, or choose the provider in /models to store a key.`,
    );
  }
  return key;
}

/** A non-streamed answer is reported in small parts, like a stream. */
function pieces(text: string): string[] {
  return text.match(/.{1,80}/gs) ?? [];
}

function addToolDeltas(
  tools: Map<number, OpenAIToolDelta>,
  deltas: OpenAIToolCallDelta[] | null | undefined,
): void {
  for (const [position, delta] of (deltas ?? []).entries()) {
    const index = delta.index ?? position;
    const current = tools.get(index) ?? { id: '', name: '', arguments: '' };
    if (delta.id) current.id = delta.id;
    if (delta.function?.name) current.name += delta.function.name;
    const args = delta.function?.arguments;
    if (typeof args === 'string') current.arguments += args;
    else if (args && typeof args === 'object') current.arguments = JSON.stringify(args);
    tools.set(index, current);
  }
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  private readonly config: LlmModelConfig;
  private readonly endpoint: string;
  private readonly headers: Record<string, string>;

  constructor(config: LlmModelConfig) {
    this.config = resolveModel(config);
    this.name = this.config.provider;
    this.model = this.config.model;
    this.endpoint = openAIEndpoint(this.config, 'openai', '/chat/completions');
    this.headers = openAIHeaders(this.config, apiKeyFor(this.config));
  }

  async stream(
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    const { maxTokens, temperature } = requestLimits(this.config, request);
    const body: Record<string, unknown> = {
      model: this.model,
      messages: toOpenAIMessages(request.system, request.messages),
      [this.config.maxTokensField ?? 'max_tokens']: maxTokens,
      ...(temperature !== undefined ? { temperature } : {}),
      ...openAIEffortBody(request.reasoningEffort),
      stream: true,
      ...(this.config.streamUsage === false ? {} : { stream_options: { include_usage: true } }),
    };
    if (request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.input_schema },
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
    let text = '';
    let usage: LLMUsage | undefined;
    let stopReason: string | null = null;
    const tools = new Map<number, OpenAIToolDelta>();
    const addText = (delta: string): void => {
      text += delta;
      onEvent({ type: 'text-delta', text: delta });
    };
    const fail = (error: PayloadError | string, raw: string): never => {
      throw payloadFailure(endpoint, typeof error === 'string' ? { message: error } : error, raw);
    };
    await postAndRead<OpenAIChunk>(
      endpoint,
      body,
      {
        onJson: (json) => {
          if (json.error) fail(json.error, JSON.stringify(json));
          const choice = json.choices?.[0];
          for (const piece of pieces(reasoningOf(choice?.message))) {
            onEvent({ type: 'thinking-delta', text: piece });
          }
          for (const piece of pieces(textOf(choice?.message?.content))) addText(piece);
          // Complete calls, not fragments, so never merge two by their `index`.
          addToolDeltas(
            tools,
            choice?.message?.tool_calls?.map((call, index) => ({ ...call, index })),
          );
          if (json.usage) usage = usageOf(json.usage);
          stopReason = choice?.finish_reason ?? null;
        },
        onEvent: (chunk, raw) => {
          if (chunk.error) fail(chunk.error, raw);
          if (chunk.usage) usage = usageOf(chunk.usage);
          const choice = chunk.choices?.[0];
          if (!choice) return;
          if (choice.finish_reason) stopReason = choice.finish_reason;
          const reasoning = reasoningOf(choice.delta);
          if (reasoning) onEvent({ type: 'thinking-delta', text: reasoning });
          const delta = textOf(choice.delta?.content);
          if (delta) addText(delta);
          addToolDeltas(tools, choice.delta?.tool_calls);
        },
      },
      signal,
    );

    const content: LLMContentBlock[] = text ? [{ type: 'text', text }] : [];
    for (const [index, call] of [...tools.entries()].sort(([a], [b]) => a - b)) {
      if (!call.name) continue;
      content.push({
        type: 'tool_use',
        id: call.id || `call_${index}`,
        name: call.name,
        input: parseToolArguments(call.arguments),
      });
    }
    return { content, stopReason, usage: usage ?? approximateUsage(request, text) };
  }
}
