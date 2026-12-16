import type { LlmModelConfig } from './config.js';
import { LLMError } from './errors.js';
import { debugLog, payloadFailure, postAndRead, requestLimits, type PayloadError } from './http.js';
import { ResponseBuilder } from './stream.js';
import { credentialFor } from './credentials.js';
import { providerMeta } from './providerMeta.js';
import { resolveModel } from './presets.js';
import type {
  LLMMessage,
  LLMProvider,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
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
  error?: PayloadError;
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
  const base = (model.baseURL ?? providerMeta('gemini').defaultBaseURL ?? '').replace(/\/+$/, '');
  const id = model.model.replace(/^models\//, '');
  return `${base}/models/${encodeURIComponent(id)}:streamGenerateContent?alt=sse`;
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
    const meta = providerMeta('gemini');
    const defaultEnv = meta.defaultKeyEnv ?? 'GEMINI_API_KEY';
    const env = this.config.apiKeyEnv ?? defaultEnv;
    const fallbacks = meta.fallbackKeyEnvs ?? [];
    const key =
      credentialFor(env) ??
      fallbacks.map((name) => credentialFor(name)).find((value) => value !== undefined);
    if (!key) {
      throw new Error(
        `opsh: model "${this.config.id}" needs a Gemini API key. Set ${env}${fallbacks.length > 0 ? ` (or ${fallbacks.join(', ')})` : ''}, or choose the provider in /models to store a key.`,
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
    const { maxTokens, temperature } = requestLimits(this.config, request);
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
    const readChunk = (chunk: GeminiChunk, raw: string): void => {
      if (chunk.error) throw payloadFailure(endpoint, chunk.error, raw);
      if (chunk.promptFeedback?.blockReason) {
        throw new LLMError(`opsh: Gemini blocked the request (${chunk.promptFeedback.blockReason})`, {
          provider: 'gemini',
          model: this.model,
          kind: 'content_policy',
          retryable: false,
        });
      }
      usage = usageOf(chunk.usageMetadata) ?? usage;
      const candidate = chunk.candidates?.[0];
      stopReason = candidate?.finishReason || stopReason;
      for (const part of candidate?.content?.parts ?? []) {
        if (part.thought) builder.addThinking(part.text, part.thoughtSignature);
        else builder.addText(part.text);
        if (part.functionCall) {
          const { id, name, args } = part.functionCall;
          builder.addTool(id, name, args ?? {}, part.thoughtSignature);
        }
      }
    };
    await postAndRead<GeminiChunk | GeminiChunk[]>(
      endpoint,
      body,
      {
        onJson: (json) => {
          for (const chunk of Array.isArray(json) ? json : [json]) readChunk(chunk, JSON.stringify(chunk));
        },
        onEvent: (chunk, raw) => readChunk(chunk as GeminiChunk, raw),
      },
      signal,
    );
    return builder.finish(stopReason, usage);
  }
}
