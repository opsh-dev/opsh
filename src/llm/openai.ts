import type { LlmModelConfig } from '../config/types.js';
import { openAIEffortBody } from './effort.js';
import type {
  LLMContentBlock,
  LLMMessage,
  LLMProvider,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMToolUseBlock,
} from './types.js';

type OpenAIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface OpenAIReasoningFields {
  reasoning_content?: string | null;
  reasoning?: string | null;
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: OpenAIReasoningFields & {
      content?: string | Array<{ type?: string; text?: string }> | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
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

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { _raw_arguments: raw };
  }
}

function approximateUsage(request: LLMRequest, text: string): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: Math.max(1, Math.ceil(JSON.stringify(request.messages).length / 4)),
    outputTokens: Math.max(1, Math.ceil(text.length / 4)),
  };
}

function apiKeyFor(model: LlmModelConfig): string | undefined {
  const env = model.apiKeyEnv ?? (model.provider === 'openai' ? 'OPENAI_API_KEY' : undefined);
  if (!env) return undefined;
  const key = process.env[env];
  if (!key) {
    throw new Error(
      `opsh: model "${model.id}" needs an API key in environment variable ${env}. opsh never writes keys to disk.`,
    );
  }
  return key;
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  private readonly endpoint: string;
  private readonly headers: Record<string, string>;

  constructor(private readonly config: LlmModelConfig) {
    this.name = config.provider;
    this.model = config.model;
    const base =
      config.baseURL ??
      (config.provider === 'openai' ? 'https://api.openai.com/v1' : undefined);
    if (!base) {
      throw new Error(
        `opsh: model "${config.id}" uses provider openai-compatible but has no baseURL. Set llm.models[].baseURL (for example http://127.0.0.1:11434/v1).`,
      );
    }
    this.endpoint = `${base.replace(/\/+$/, '')}/chat/completions`;
    const key = apiKeyFor(config);
    this.headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    };
  }

  async stream(
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    const body = {
      model: this.model,
      messages: toOpenAIMessages(request.system, request.messages),
      tools: request.tools.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.input_schema },
      })),
      tool_choice: 'auto',
      [this.config.maxTokensField ?? 'max_tokens']: request.maxTokens,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...openAIEffortBody(request.reasoningEffort),
      stream: true,
      ...(this.config.streamUsage === false ? {} : { stream_options: { include_usage: true } }),
    };

    let response: Response;
    try {
      response = await fetch(this.endpoint, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw new Error('opsh: LLM request cancelled');
      throw new Error(
        `opsh: cannot reach ${this.config.provider} endpoint ${this.endpoint}: ${(error as Error).message}`,
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `opsh: ${this.config.provider} request failed (${this.model}) with HTTP ${response.status}: ${detail.slice(0, 500)}`,
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json') || !response.body) {
      return this.readNonStreaming(response, request, onEvent);
    }

    return this.readStreaming(response, request, onEvent, signal);
  }

  private async readNonStreaming(
    response: Response,
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
  ): Promise<LLMResponse> {
    const json = (await response.json()) as {
      choices?: Array<{
        message?: OpenAIReasoningFields & { content?: string | null; tool_calls?: OpenAIToolCall[] };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = json.choices?.[0];
    const reasoning = reasoningOf(choice?.message);
    if (reasoning) {
      for (const piece of reasoning.match(/.{1,80}/gs) ?? [reasoning]) {
        onEvent({ type: 'thinking-delta', text: piece });
      }
    }
    const text = choice?.message?.content ?? '';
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
    const approx = approximateUsage(request, text);
    return {
      content,
      stopReason: choice?.finish_reason ?? null,
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? approx.inputTokens,
        outputTokens: json.usage?.completion_tokens ?? approx.outputTokens,
      },
    };
  }

  private async readStreaming(
    response: Response,
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let finishReason: string | null = null;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    const toolMap = new Map<number, OpenAIToolDelta>();

    const processLine = (line: string): boolean => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) return false;
      if (!trimmed.startsWith('data:')) return false;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') return true;
      let chunk: OpenAIChunk;
      try {
        chunk = JSON.parse(data) as OpenAIChunk;
      } catch {
        return false;
      }
      if (chunk.usage) {
        usage = {
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
        };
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
        if (delta.function?.arguments) current.arguments += delta.function.arguments;
        toolMap.set(index, current);
      }
      return false;
    };

    try {
      let finished = false;
      while (!finished) {
        if (signal?.aborted) throw new Error('opsh: LLM request cancelled');
        const { done, value } = await reader.read();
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
    const approx = approximateUsage(request, text);
    return {
      content,
      stopReason: finishReason,
      usage: usage ?? approx,
    };
  }
}
