import type { Anthropic } from '@anthropic-ai/sdk';
import type { LlmModelConfig } from './config.js';
import { anthropicEffortParams } from './effort.js';
import { LLMError, classifyFailure } from './errors.js';
import { debugLog } from './http.js';
import { credentialFor } from './credentials.js';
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

const CACHE_CONTROL = { type: 'ephemeral' as const };

export function buildAnthropicSystem(
  system: string,
  promptCaching: boolean,
): string | Anthropic.TextBlockParam[] {
  return promptCaching ? [{ type: 'text', text: system, cache_control: CACHE_CONTROL }] : system;
}

export function buildAnthropicTools(
  request: LLMRequest,
  promptCaching: boolean,
): Anthropic.Tool[] {
  return request.tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
    ...(promptCaching && index === request.tools.length - 1 ? { cache_control: CACHE_CONTROL } : {}),
  })) as unknown as Anthropic.Tool[];
}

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

export function buildAnthropicMessages(
  messages: LLMMessage[],
  promptCaching: boolean,
): Anthropic.MessageParam[] {
  const mapped = messages.map((message) => ({
    role: message.role,
    content: contentToAnthropic(message.content),
  }));
  if (!promptCaching || mapped.length === 0) return mapped;
  // Cache the prefix up to the newest block. System and tools carry the other
  // breakpoints; Anthropic allows up to four.
  const last = mapped[mapped.length - 1]!;
  const blocks = last.content as Anthropic.ContentBlockParam[];
  const tail = blocks[blocks.length - 1];
  if (tail && (tail.type === 'text' || tail.type === 'tool_result')) {
    blocks[blocks.length - 1] = { ...tail, cache_control: CACHE_CONTROL } as Anthropic.ContentBlockParam;
  }
  return mapped;
}

export function anthropicUsageOf(usage: Anthropic.Usage): LLMUsage {
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const result: LLMUsage = {
    inputTokens: (usage.input_tokens ?? 0) + cacheRead + cacheWrite,
    outputTokens: usage.output_tokens ?? 0,
  };
  if (cacheRead > 0) result.cacheReadTokens = cacheRead;
  if (cacheWrite > 0) result.cacheWriteTokens = cacheWrite;
  return result;
}

/**
 * The Anthropic SDK appends `/v1/messages` to its base URL. Accept both the
 * SDK form (`https://host/anthropic`) and the AI SDK form that includes the
 * version segment (`https://host/anthropic/v1`) so catalog and config URLs
 * do not produce `/v1/v1/messages`.
 */
function baseURLForSdk(baseURL: string): string {
  return baseURL.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function timeoutOf(config: LlmModelConfig): number {
  return config.requestTimeoutMs ?? 120_000;
}

function idleTimeoutOf(config: LlmModelConfig): number {
  return config.streamIdleTimeoutMs ?? 60_000;
}

export class AnthropicProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  private readonly config: LlmModelConfig;
  private readonly apiKey: string;
  private client?: Anthropic;
  private readonly promptCaching: boolean;

  constructor(config: LlmModelConfig) {
    this.config = resolveModel(config);
    this.name = this.config.provider;
    this.model = this.config.model;
    this.promptCaching = this.config.promptCaching ?? true;
    const env = this.config.apiKeyEnv ?? 'ANTHROPIC_API_KEY';
    const apiKey =
      credentialFor(env) ??
      (env !== 'ANTHROPIC_API_KEY' ? credentialFor('ANTHROPIC_API_KEY') : undefined);
    if (!apiKey) {
      throw new Error(
        `opsh: model "${this.config.id}" needs an Anthropic API key. Set ${env} (or ANTHROPIC_API_KEY), or choose the provider in /models to store a key.`,
      );
    }
    this.apiKey = apiKey;
  }

  /** The SDK is a large module, so load it with the first request, not at startup. */
  private async sdkClient(): Promise<Anthropic> {
    if (!this.client) {
      const sdk = await import('@anthropic-ai/sdk');
      this.client ??= new sdk.Anthropic({
        apiKey: this.apiKey,
        ...(this.config.baseURL ? { baseURL: baseURLForSdk(this.config.baseURL) } : {}),
        // Retries are owned by runModelCall so they are bounded, visible, and
        // consistent with every other provider.
        maxRetries: 0,
        timeout: this.config.requestTimeoutMs ?? 120_000,
      });
    }
    return this.client;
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
    const tools = buildAnthropicTools(request, this.promptCaching);

    debugLog('request', {
      provider: this.name,
      model: this.model,
      tools: tools.length,
      maxTokens,
      promptCaching: this.promptCaching,
      stream: true,
    });

    const controller = new AbortController();
    const onCallerAbort = (): void => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onCallerAbort, { once: true });

    const totalMs = timeoutOf(this.config);
    const idleMs = idleTimeoutOf(this.config);
    let timedOut = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
      idleTimer = undefined;
      totalTimer = undefined;
    };
    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      if (idleMs <= 0) return;
      idleTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, idleMs);
      idleTimer.unref?.();
    };

    totalTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, totalMs);
    totalTimer.unref?.();

    try {
      const client = await this.sdkClient();
      const stream = client.messages.stream(
        {
          model: this.model,
          max_tokens: maxTokens,
          system: buildAnthropicSystem(request.system, this.promptCaching),
          messages: buildAnthropicMessages(request.messages, this.promptCaching),
          ...(tools.length > 0 ? { tools } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
          ...anthropicEffortParams(request.reasoningEffort),
        },
        { signal: controller.signal },
      );
      stream.on('connect', armIdle);
      stream.on('streamEvent', armIdle);
      stream.on('text', (delta) => {
        armIdle();
        onEvent({ type: 'text-delta', text: delta });
      });
      stream.on('thinking', (delta) => {
        armIdle();
        onEvent({ type: 'thinking-delta', text: delta });
      });
      armIdle();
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
        usage: anthropicUsageOf(message.usage),
      };
    } catch (error) {
      if (signal?.aborted) {
        throw new LLMError('opsh: LLM request cancelled', {
          provider: this.name,
          model: this.model,
          kind: 'aborted',
          retryable: false,
          cause: error,
        });
      }
      if (timedOut) {
        throw new LLMError(`opsh: ${this.name} stream timed out`, {
          provider: this.name,
          model: this.model,
          kind: 'timeout',
          phase: 'stream',
          retryable: true,
          cause: error,
        });
      }
      const details = error as {
        status?: number;
        headers?: Headers | Record<string, string>;
        error?: unknown;
      };
      throw classifyFailure({
        provider: this.name,
        model: this.model,
        phase: details.status === undefined ? 'stream' : 'request',
        ...(details.status !== undefined ? { status: details.status } : {}),
        ...(details.headers !== undefined ? { headers: details.headers } : {}),
        ...(details.error !== undefined
          ? { data: details.error, body: JSON.stringify(details.error) }
          : {}),
        message: error instanceof Error ? error.message : String(error),
        cause: error,
      });
    } finally {
      clearTimers();
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }
}
