import type { LlmModelConfig } from '../config/types.js';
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

interface ResponsesError {
  message?: string;
  code?: string | number;
  type?: string;
  status?: string | number;
}

interface ResponsesStreamEvent {
  type: string;
  delta?: string;
  item?: ResponsesOutputItem;
  response?: {
    usage?: ResponsesUsage;
    status?: string;
    incomplete_details?: { reason?: string };
    output?: ResponsesOutputItem[];
    error?: ResponsesError;
  };
  error?: ResponsesError;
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

function endpointFor(model: LlmModelConfig): string {
  const base =
    model.baseURL ??
    (model.provider === 'openai-responses' ? 'https://api.openai.com/v1' : undefined);
  if (!base) {
    throw new Error(
      `opsh: model "${model.id}" uses provider ${model.provider} but has no baseURL. Set llm.models[].baseURL or a preset.`,
    );
  }
  const trimmed = base.replace(/\/+$/, '');
  const [pathname, query] = trimmed.split('?');
  const path = pathname!.endsWith('/responses') ? pathname! : `${pathname}/responses`;
  return query ? `${path}?${query}` : path;
}

function timeoutOf(model: LlmModelConfig): number {
  return model.requestTimeoutMs ?? 120_000;
}

function idleTimeoutOf(model: LlmModelConfig): number {
  return model.streamIdleTimeoutMs ?? 60_000;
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
    this.endpoint = endpointFor(this.config);
    const env = this.config.apiKeyEnv ?? 'OPENAI_API_KEY';
    const key = credentialFor(env);
    if (!key) {
      throw new Error(
        `opsh: model "${this.config.id}" needs an OpenAI API key. Set ${env} in the environment, or choose the provider in /models to store a key.`,
      );
    }
    this.headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(this.config.apiKeyHeader
        ? { [this.config.apiKeyHeader]: key }
        : { authorization: `Bearer ${key}` }),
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
          return await this.readJson(response, request, onEvent);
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

  private async readJson(
    response: Response,
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
  ): Promise<LLMResponse> {
    const json = (await response.json()) as {
      output?: ResponsesOutputItem[];
      usage?: ResponsesUsage;
      status?: string;
      incomplete_details?: { reason?: string };
      error?: ResponsesError;
    };
    if (json.error) throw this.failureForError(json.error, JSON.stringify(json));
    if (json.status === 'failed') {
      throw this.failureForError(
        { message: 'OpenAI Responses request failed' },
        JSON.stringify(json),
      );
    }
    const accumulator = this.newAccumulator(onEvent);
    accumulator.processOutput(json.output ?? []);
    if (json.usage) accumulator.setUsage(json.usage);
    return accumulator.finish(json.incomplete_details?.reason ?? json.status ?? null, request);
  }

  private failureForError(error: ResponsesError, raw: string): LLMError {
    const status = numericStatus(error.code) ?? numericStatus(error.status);
    return classifyFailure({
      provider: this.name,
      model: this.model,
      phase: 'stream',
      ...(status !== undefined ? { status } : {}),
      data: error,
      body: raw,
      ...(error.message ? { message: error.message } : {}),
    });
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
    const accumulator = this.newAccumulator(onEvent);
    let buffer = '';
    let stopReason: string | null = null;
    let completed = false;

    const processLine = (line: string): boolean => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) return false;
      const data = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
      if (data === '[DONE]') return true;
      if (!data.startsWith('{')) return false;
      let event: ResponsesStreamEvent;
      try {
        event = JSON.parse(data) as ResponsesStreamEvent;
      } catch {
        return false;
      }
      switch (event.type) {
        case 'response.output_text.delta':
          if (event.delta) accumulator.appendText(event.delta);
          break;
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta':
          if (event.delta) accumulator.appendThinking(event.delta);
          break;
        case 'response.output_item.done':
          // Text and reasoning are already delivered as deltas; only capture
          // completed function calls here to avoid duplicating the message.
          if (event.item?.type === 'function_call') accumulator.processOutput([event.item]);
          break;
        case 'response.completed':
        case 'response.incomplete': {
          completed = true;
          if (event.response?.usage) accumulator.setUsage(event.response.usage);
          // Text already arrived as deltas; this is a fallback for function calls.
          const toolItems = event.response?.output?.filter((item) => item.type === 'function_call');
          if (toolItems && toolItems.length > 0) accumulator.processOutput(toolItems);
          stopReason =
            event.type === 'response.incomplete'
              ? event.response?.incomplete_details?.reason ?? 'incomplete'
              : event.response?.status ?? null;
          break;
        }
        case 'response.failed':
        case 'error':
          throw this.failureForError(
            event.error ?? event.response?.error ?? { message: event.type },
            data,
          );
        default:
          break;
      }
      return false;
    };

    try {
      while (true) {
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
            await reader.cancel().catch(() => undefined);
            buffer = '';
            break;
          }
          newline = buffer.indexOf('\n');
        }
        if (completed) break;
      }
      if (!completed && buffer.trim()) processLine(buffer);
      return accumulator.finish(stopReason, request);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private newAccumulator(onEvent: (event: LLMStreamEvent) => void): {
    appendText: (text: string) => void;
    appendThinking: (text: string) => void;
    processOutput: (items: ResponsesOutputItem[]) => void;
    setUsage: (usage: ResponsesUsage) => void;
    finish: (stopReason: string | null, request: LLMRequest) => LLMResponse;
  } {
    let text = '';
    let thinking = '';
    let usage: LLMUsage | undefined;
    const toolCalls: LLMToolUseBlock[] = [];
    const seen = new Set<string>();

    const addToolCall = (item: ResponsesOutputItem): void => {
      if (item.type !== 'function_call' || !item.name) return;
      const id = item.call_id ?? item.id ?? `call_${toolCalls.length}`;
      if (seen.has(id)) return;
      seen.add(id);
      toolCalls.push({
        type: 'tool_use',
        id,
        name: item.name,
        input: parseArguments(item.arguments),
      });
    };

    return {
      appendText: (delta) => {
        text += delta;
        onEvent({ type: 'text-delta', text: delta });
      },
      appendThinking: (delta) => {
        thinking += delta;
        onEvent({ type: 'thinking-delta', text: delta });
      },
      processOutput: (items) => {
        for (const item of items) {
          if (item.type === 'function_call') addToolCall(item);
          else if (item.type === 'message') {
            for (const part of item.content ?? []) {
              if (part.type === 'output_text' && part.text) {
                text += part.text;
                onEvent({ type: 'text-delta', text: part.text });
              }
            }
          } else if (item.type === 'reasoning') {
            for (const part of item.summary ?? []) {
              if (part.text) {
                thinking += part.text;
                onEvent({ type: 'thinking-delta', text: part.text });
              }
            }
          }
        }
      },
      setUsage: (reported) => {
        usage = usageOf(reported);
      },
      finish: (stopReason, _request) => {
        const content: LLMContentBlock[] = [];
        if (text) content.push({ type: 'text', text });
        if (thinking) content.push({ type: 'thinking', thinking, signature: '' });
        content.push(...toolCalls);
        return {
          content,
          stopReason,
          usage: usage ?? { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
  }
}
