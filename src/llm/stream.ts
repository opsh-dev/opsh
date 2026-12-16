import type { LLMContentBlock, LLMResponse, LLMStreamEvent, LLMToolUseBlock, LLMUsage } from './types.js';

export function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return { _raw_arguments: raw };
  }
}

export type SseLineResult =
  | { kind: 'data'; data: string }
  | { kind: 'done' };

/**
 * Parse one SSE line into a JSON payload or the stream terminator. A bare JSON
 * line is accepted too, because some gateways omit the `data:` prefix.
 */
export function parseSseLine(line: string): SseLineResult | undefined {
  const trimmed = line.trim();
  const data = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
  if (data === '[DONE]') return { kind: 'done' };
  return data.startsWith('{') ? { kind: 'data', data } : undefined;
}

/** Collects the parts of one response and reports text as it arrives. */
export class ResponseBuilder {
  text = '';
  private thinking = '';
  private signature = '';
  private readonly tools: LLMToolUseBlock[] = [];

  constructor(private readonly onEvent: (event: LLMStreamEvent) => void) {}

  addText(delta: string | undefined): void {
    if (!delta) return;
    this.text += delta;
    this.onEvent({ type: 'text-delta', text: delta });
  }

  addThinking(delta: string | undefined, signature?: string): void {
    if (!delta) return;
    this.thinking += delta;
    if (signature) this.signature = signature;
    this.onEvent({ type: 'thinking-delta', text: delta });
  }

  /** Add a complete call. A repeated provider id is the same call sent twice. */
  addTool(id: string | undefined, name: string, input: Record<string, unknown>, thoughtSignature?: string): void {
    const callId = id ?? `call_${this.tools.length}`;
    if (this.tools.some((tool) => tool.id === callId)) return;
    this.tools.push({
      type: 'tool_use',
      id: callId,
      name,
      input,
      ...(thoughtSignature ? { thought_signature: thoughtSignature } : {}),
    });
  }

  finish(stopReason: string | null, usage?: LLMUsage): LLMResponse {
    const content: LLMContentBlock[] = [];
    if (this.text) content.push({ type: 'text', text: this.text });
    if (this.thinking) {
      content.push({ type: 'thinking', thinking: this.thinking, signature: this.signature });
    }
    content.push(...this.tools);
    return { content, stopReason, usage: usage ?? { inputTokens: 0, outputTokens: 0 } };
  }
}
