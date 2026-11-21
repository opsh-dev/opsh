import type { LlmModelConfig } from '../config/types.js';
import { openAIEffortBody } from './effort.js';
import { LLMError, classifyFailure, numericStatus } from './errors.js';
import { debugLog, fetchOnce, readWithIdleTimeout } from './http.js';
import { credentialFor } from './credentials.js';
import { resolveModel } from './presets.js';
import type {
  LLMContentBlock,
  LLMMessage,
  LLMProvider,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMToolUseBlock,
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

interface OpenAIErrorPayload {
  message?: string;
  type?: string;
  code?: string | number;
  status?: string | number;
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: OpenAIReasoningFields & {
      content?: string | Array<{ type?: string; text?: string }> | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string | Record<string, unknown> };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: OpenAIUsage | null;
  error?: OpenAIErrorPayload | string;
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

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { _raw_arguments: raw };
  }
}

function approximateUsage(request: LLMRequest, text: string): LLMUsage {
  return {
    inputTokens: Math.max(1, Math.ceil(JSON.stringify({ system: request.system, messages: request.messages, tools: request.tools }).length / 4)),
    outputTokens: Math.max(1, Math.ceil(text.length / 4)),
  };
}

function usageOf(usage: OpenAIUsage | null | undefined, request: LLMRequest, text: string): LLMUsage {
  if (!usage) return approximateUsage(request, text);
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
  const env = model.apiKeyEnv ?? (model.provider === 'openai' ? 'OPENAI_API_KEY' : undefined);
  if (!env) return undefined;
  const key = credentialFor(env);
  if (!key) {
    throw new Error(
      `opsh: model "${model.id}" needs an API key. Set ${env} in the environment, or choose the provider in /models to store a key.`,
    );
  }
  return key;
}

function endpointFor(model: LlmModelConfig): string {
  const base =
    model.baseURL ??
    (model.provider === 'openai' ? 'https://api.openai.com/v1' : undefined);
  if (!base) {
    throw new Error(
      `opsh: model "${model.id}" uses provider ${model.provider} but has no baseURL. Set llm.models[].baseURL or a preset.`,
    );
  }
  const trimmed = base.replace(/\/+$/, '');
  const [pathname, query] = trimmed.split('?');
  const path = pathname!.endsWith('/chat/completions') ? pathname! : `${pathname}/chat/completions`;
  return query ? `${path}?${query}` : path;
}

function timeoutOf(model: LlmModelConfig): number {
  return model.requestTimeoutMs ?? 120_000;
}

function idleTimeoutOf(model: LlmModelConfig): number {
  return model.streamIdleTimeoutMs ?? 60_000;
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
    this.endpoint = endpointFor(this.config);
    const key = apiKeyFor(this.config);
    this.headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(key
        ? this.config.apiKeyHeader
          ? { [this.config.apiKeyHeader]: key }
          : { authorization: `Bearer ${key}` }
        : {}),
      ...(this.config.headers ?? {}),
    };
  }

  async stream(
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    const maxTokens = Math.min(request.maxTokens, this.config.maxOutputTokens ?? request.maxTokens);
    const temperature =
      this.config.temperature === null
        ? undefined
        : this.config.temperature ?? request.temperature;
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

    const { response, signal: requestSignal, abort, cleanup } = await fetchOnce(
      this.endpoint,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(body),
      },
      {
        provider: this.name,
        model: this.model,
        timeoutMs: timeoutOf(this.config),
        ...(signal ? { signal } : {}),
      },
    );

    try {
      try {
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json') || !response.body) {
          return await this.readNonStreaming(response, request, onEvent);
        }
        return await this.readStreaming(
          response,
          request,
          onEvent,
          requestSignal,
          signal,
          abort,
        );
      } catch (error) {
        if (error instanceof LLMError) throw error;
        if (signal?.aborted) {
          throw new LLMError('opsh: LLM request cancelled', {
            provider: this.name,
            model: this.model,
            kind: 'aborted',
            retryable: false,
            cause: error,
          });
        }
        if (requestSignal.aborted) {
          throw new LLMError(`opsh: ${this.name} request timed out (${timeoutOf(this.config)}ms)`, {
            provider: this.name,
            model: this.model,
            kind: 'timeout',
            retryable: true,
            cause: error,
          });
        }
        throw classifyFailure({
          provider: this.name,
          model: this.model,
          phase: 'stream',
          cause: error,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      cleanup();
    }
  }

  private failureForError(
    error: OpenAIErrorPayload | string | undefined,
    raw: string,
  ): LLMError {
    const data = typeof error === 'string' ? { message: error } : error;
    const status = numericStatus(data?.code) ?? numericStatus(data?.status);
    return classifyFailure({
      provider: this.name,
      model: this.model,
      phase: 'stream',
      ...(status !== undefined ? { status } : {}),
      data,
      body: raw,
      ...(data?.message ? { message: data.message } : {}),
    });
  }

  private async readNonStreaming(
    response: Response,
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
  ): Promise<LLMResponse> {
    const json = (await response.json()) as {
      choices?: Array<{
        message?: OpenAIReasoningFields & {
          content?: string | Array<{ type?: string; text?: string }> | null;
          tool_calls?: OpenAIToolCall[];
        };
        finish_reason?: string | null;
      }>;
      usage?: OpenAIUsage;
      error?: OpenAIErrorPayload | string;
    };
    if (json.error) {
      throw this.failureForError(json.error, JSON.stringify(json));
    }
    const choice = json.choices?.[0];
    const reasoning = reasoningOf(choice?.message);
    if (reasoning) {
      for (const piece of reasoning.match(/.{1,80}/gs) ?? [reasoning]) {
        onEvent({ type: 'thinking-delta', text: piece });
      }
    }
    const text = textOf(choice?.message?.content);
    if (text) {
      for (const piece of text.match(/.{1,80}/gs) ?? [text]) onEvent({ type: 'text-delta', text: piece });
    }
    const content: LLMContentBlock[] = [];
    if (text) content.push({ type: 'text', text });
    for (const [index, call] of (choice?.message?.tool_calls ?? []).entries()) {
      content.push({
        type: 'tool_use',
        id: call.id || `call_${index}`,
        name: call.function.name,
        input: parseArguments(call.function.arguments),
      });
    }
    return {
      content,
      stopReason: choice?.finish_reason ?? null,
      usage: usageOf(json.usage, request, text),
    };
  }

  private async readStreaming(
    response: Response,
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal: AbortSignal,
    callerSignal: AbortSignal | undefined,
    abort: () => void,
  ): Promise<LLMResponse> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let finishReason: string | null = null;
    let usage: LLMUsage | undefined;
    const toolMap = new Map<number, OpenAIToolDelta>();

    const processLine = (line: string): boolean => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) return false;
      const data = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
      if (data === '[DONE]') return true;
      if (!data.startsWith('{')) return false;
      let chunk: OpenAIChunk;
      try {
        chunk = JSON.parse(data) as OpenAIChunk;
      } catch {
        return false;
      }
      if (chunk.error) throw this.failureForError(chunk.error, data);
      if (chunk.usage) {
        usage = usageOf(chunk.usage, request, text);
      }
      const choice = chunk.choices?.[0];
      if (!choice) return false;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const deltaReasoning = reasoningOf(choice.delta);
      if (deltaReasoning) onEvent({ type: 'thinking-delta', text: deltaReasoning });
      const deltaText = textOf(choice.delta?.content);
      if (deltaText) {
        text += deltaText;
        onEvent({ type: 'text-delta', text: deltaText });
      }
      for (const [position, delta] of (choice.delta?.tool_calls ?? []).entries()) {
        const index = delta.index ?? position;
        const current = toolMap.get(index) ?? { id: '', name: '', arguments: '' };
        if (delta.id) current.id = delta.id;
        if (delta.function?.name) current.name += delta.function.name;
        if (typeof delta.function?.arguments === 'string') current.arguments += delta.function.arguments;
        else if (delta.function?.arguments && typeof delta.function.arguments === 'object') {
          current.arguments = JSON.stringify(delta.function.arguments);
        }
        toolMap.set(index, current);
      }
      return false;
    };

    try {
      let finished = false;
      while (!finished) {
        if (signal.aborted) throw new Error('opsh: LLM request cancelled');
        const { done, value } = await readWithIdleTimeout(() => reader.read(), {
          provider: this.name,
          model: this.model,
          idleMs: idleTimeoutOf(this.config),
          requestSignal: signal,
          ...(callerSignal ? { callerSignal } : {}),
          abort,
        });
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (processLine(line)) {
            finished = true;
            await reader.cancel().catch(() => undefined);
            buffer = '';
            break;
          }
          newline = buffer.indexOf('\n');
        }
      }
      if (!finished && buffer.trim()) processLine(buffer);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }

    const content: LLMContentBlock[] = [];
    if (text) content.push({ type: 'text', text });
    for (const [index, call] of [...toolMap.entries()].sort(([a], [b]) => a - b)) {
      if (!call.name) continue;
      const toolUse: LLMToolUseBlock = {
        type: 'tool_use',
        id: call.id || `call_${index}`,
        name: call.name,
        input: parseArguments(call.arguments),
      };
      content.push(toolUse);
    }
    return {
      content,
      stopReason: finishReason,
      usage: usage ?? approximateUsage(request, text),
    };
  }
}
