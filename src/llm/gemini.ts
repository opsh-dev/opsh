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

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiError {
  code?: number;
  message?: string;
  status?: string;
  details?: unknown[];
}

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: GeminiPart[]; role?: string };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
    totalTokenCount?: number;
  };
  promptFeedback?: { blockReason?: string };
  error?: GeminiError;
}

function sanitizeSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeSchema);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      // Gemini rejects several JSON Schema keywords that are valid elsewhere.
      if (key === 'additionalProperties' || key === '$schema' || key === '$id' || key === 'title') continue;
      out[key] = sanitizeSchema(entry);
    }
    return out;
  }
  return value;
}

function pushContent(contents: GeminiContent[], role: 'user' | 'model', parts: GeminiPart[]): void {
  if (parts.length === 0) return;
  const last = contents[contents.length - 1];
  if (last && last.role === role) last.parts.push(...parts);
  else contents.push({ role, parts });
}

function messagesToGemini(messages: LLMMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];
  const toolNames = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      const parts: GeminiPart[] = [];
      for (const block of message.content) {
        if (block.type === 'text') parts.push({ text: block.text });
        else if (block.type === 'thinking') {
          parts.push({
            text: block.thinking,
            thought: true,
            ...(block.signature ? { thoughtSignature: block.signature } : {}),
          });
        } else if (block.type === 'tool_use') {
          toolNames.set(block.id, block.name);
          parts.push({
            functionCall: { id: block.id, name: block.name, args: block.input },
            ...(block.thought_signature ? { thoughtSignature: block.thought_signature } : {}),
          });
        }
        // Redacted thinking is Anthropic-specific and has no Gemini equivalent.
      }
      pushContent(contents, 'model', parts);
      continue;
    }

    const parts: GeminiPart[] = [];
    for (const block of message.content) {
      if (block.type === 'text') parts.push({ text: block.text });
      else if (block.type === 'tool_result') {
        parts.push({
          functionResponse: {
            name: toolNames.get(block.tool_use_id) ?? block.tool_name ?? 'tool',
            response: block.is_error ? { error: block.content } : { result: block.content },
          },
        });
      }
    }
    pushContent(contents, 'user', parts);
  }
  return contents;
}

function thinkingBudget(effort: LLMRequest['reasoningEffort']): number | undefined {
  if (effort === 'low') return 1024;
  if (effort === 'medium') return 4096;
  if (effort === 'high') return 8192;
  return undefined;
}

function usageOf(metadata: GeminiChunk['usageMetadata']): LLMUsage | undefined {
  if (!metadata) return undefined;
  const thoughts = metadata.thoughtsTokenCount ?? 0;
  const result: LLMUsage = {
    inputTokens: metadata.promptTokenCount ?? 0,
    outputTokens: (metadata.candidatesTokenCount ?? 0) + thoughts,
  };
  const cached = metadata.cachedContentTokenCount;
  if (cached !== undefined && cached > 0) result.cacheReadTokens = cached;
  if (thoughts > 0) result.reasoningTokens = thoughts;
  return result;
}

function endpointFor(model: LlmModelConfig): string {
  const base = (model.baseURL ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const id = model.model.replace(/^models\//, '');
  return `${base}/models/${encodeURIComponent(id)}:streamGenerateContent?alt=sse`;
}

function timeoutOf(model: LlmModelConfig): number {
  return model.requestTimeoutMs ?? 120_000;
}

function idleTimeoutOf(model: LlmModelConfig): number {
  return model.streamIdleTimeoutMs ?? 60_000;
}

export class GeminiProvider implements LLMProvider {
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
    const env = this.config.apiKeyEnv ?? 'GEMINI_API_KEY';
    const key = credentialFor(env) ?? credentialFor('GOOGLE_API_KEY');
    if (!key) {
      throw new Error(
        `opsh: model "${this.config.id}" needs a Gemini API key. Set ${env} (or GOOGLE_API_KEY), or choose the provider in /models to store a key.`,
      );
    }
    this.headers = {
      'content-type': 'application/json',
      ...(this.config.apiKeyHeader
        ? { [this.config.apiKeyHeader]: key }
        : { 'x-goog-api-key': key }),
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
    const budget = thinkingBudget(request.reasoningEffort);
    const body: Record<string, unknown> = {
      contents: messagesToGemini(request.messages),
      ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(temperature !== undefined ? { temperature } : {}),
        ...(budget !== undefined
          ? { thinkingConfig: { includeThoughts: true, thinkingBudget: budget } }
          : {}),
      },
      ...(request.tools.length > 0
        ? {
            tools: [
              {
                functionDeclarations: request.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  parameters: sanitizeSchema(tool.input_schema),
                })),
              },
            ],
          }
        : {}),
    };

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

  private failureForChunk(chunk: GeminiChunk, raw: string): LLMError | undefined {
    if (!chunk.error) return undefined;
    const status = numericStatus(chunk.error.code);
    return classifyFailure({
      provider: this.name,
      model: this.model,
      phase: 'stream',
      ...(status !== undefined ? { status } : {}),
      data: chunk.error,
      body: raw,
      ...(chunk.error.message ? { message: chunk.error.message } : {}),
    });
  }

  private processChunk(accumulator: ReturnType<GeminiProvider['newAccumulator']>, chunk: GeminiChunk, raw: string): void {
    const failure = this.failureForChunk(chunk, raw);
    if (failure) throw failure;
    accumulator.process(chunk);
  }

  private async readJson(
    response: Response,
    _request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
  ): Promise<LLMResponse> {
    const json = (await response.json()) as GeminiChunk | GeminiChunk[];
    const accumulator = this.newAccumulator(onEvent);
    for (const chunk of Array.isArray(json) ? json : [json]) {
      this.processChunk(accumulator, chunk, JSON.stringify(chunk));
    }
    return accumulator.finish();
  }

  private async readStreaming(
    response: Response,
    _request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal: AbortSignal,
    callerSignal: AbortSignal | undefined,
    abort: () => void,
  ): Promise<LLMResponse> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const accumulator = this.newAccumulator(onEvent);
    let buffer = '';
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
          const trimmed = line.trim();
          if (trimmed.startsWith('data:')) {
            const data = trimmed.slice(5).trim();
            if (data && data !== '[DONE]') {
              let chunk: GeminiChunk | undefined;
              try {
                chunk = JSON.parse(data) as GeminiChunk;
              } catch {
                // Ignore malformed chunks; the next valid chunk can still complete the response.
              }
              if (chunk) this.processChunk(accumulator, chunk, data);
            }
          }
          newline = buffer.indexOf('\n');
        }
      }
      const tail = buffer.trim();
      if (tail.startsWith('data:')) {
        const data = tail.slice(5).trim();
        if (data && data !== '[DONE]') {
          let chunk: GeminiChunk | undefined;
          try {
            chunk = JSON.parse(data) as GeminiChunk;
          } catch {
            // Ignore a truncated final chunk.
          }
          if (chunk) this.processChunk(accumulator, chunk, data);
        }
      }
      return accumulator.finish();
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private newAccumulator(onEvent: (event: LLMStreamEvent) => void): {
    process: (chunk: GeminiChunk) => void;
    finish: () => LLMResponse;
  } {
    let text = '';
    let thinking = '';
    let signature = '';
    let finishReason: string | null = null;
    let usage: LLMUsage | undefined;
    const toolCalls: LLMToolUseBlock[] = [];
    const seenToolCalls = new Set<string>();

    return {
      process: (chunk: GeminiChunk) => {
        if (chunk.promptFeedback?.blockReason) {
          throw new LLMError(
            `opsh: Gemini blocked the request (${chunk.promptFeedback.blockReason})`,
            {
              provider: 'gemini',
              model: this.model,
              kind: 'content_policy',
              retryable: false,
            },
          );
        }
        const chunkUsage = usageOf(chunk.usageMetadata);
        if (chunkUsage) usage = chunkUsage;
        const candidate = chunk.candidates?.[0];
        if (!candidate) return;
        if (candidate.finishReason) finishReason = candidate.finishReason;
        for (const part of candidate.content?.parts ?? []) {
          if (part.text) {
            if (part.thought) {
              thinking += part.text;
              if (part.thoughtSignature) signature = part.thoughtSignature;
              onEvent({ type: 'thinking-delta', text: part.text });
            } else {
              text += part.text;
              onEvent({ type: 'text-delta', text: part.text });
            }
          }
          if (part.functionCall) {
            const id = part.functionCall.id ?? `call_${toolCalls.length}`;
            if (seenToolCalls.has(id)) continue;
            seenToolCalls.add(id);
            toolCalls.push({
              type: 'tool_use',
              id,
              name: part.functionCall.name,
              input: part.functionCall.args ?? {},
              ...(part.thoughtSignature ? { thought_signature: part.thoughtSignature } : {}),
            });
          }
        }
      },
      finish: () => {
        const content: LLMContentBlock[] = [];
        if (text) content.push({ type: 'text', text });
        if (thinking) content.push({ type: 'thinking', thinking, signature });
        content.push(...toolCalls);
        return {
          content,
          stopReason: finishReason,
          usage: usage ?? { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
  }
}
