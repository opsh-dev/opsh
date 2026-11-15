import type { LLMContentBlock, LLMProvider, LLMRequest, LLMResponse, LLMStreamEvent } from './types.js';

export type MockResponder = (request: LLMRequest, callIndex: number) => LLMResponse | Promise<LLMResponse>;

export class MockLLMProvider implements LLMProvider {
  readonly name = 'mock';
  readonly model = 'mock-model';
  readonly requests: LLMRequest[] = [];
  private index = 0;

  constructor(private readonly responder: MockResponder) {}

  async stream(
    request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    if (signal?.aborted) throw new Error('opsh: LLM request cancelled');
    this.requests.push(structuredClone(request));
    const response = await this.responder(request, this.index++);
    for (const block of response.content) {
      if (block.type === 'text') {
        for (const piece of chunkText(block.text)) onEvent({ type: 'text-delta', text: piece });
      } else if (block.type === 'thinking') {
        for (const piece of chunkText(block.thinking)) onEvent({ type: 'thinking-delta', text: piece });
      }
    }
    return response;
  }
}

function chunkText(text: string): string[] {
  if (text.length < 80) return [text];
  return text.match(/.{1,80}/gs) ?? [text];
}

export function textResponse(text: string, extra: LLMContentBlock[] = []): LLMResponse {
  return {
    content: [{ type: 'text', text }, ...extra],
    stopReason: extra.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn',
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}

export function toolResponse(name: string, input: Record<string, unknown>, id = `tool-${Date.now()}`): LLMResponse {
  return {
    content: [{ type: 'tool_use', id, name, input }],
    stopReason: 'tool_use',
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}

export function textAndToolResponse(text: string, name: string, input: Record<string, unknown>, id = `tool-${Date.now()}`): LLMResponse {
  return {
    content: [
      { type: 'text', text },
      { type: 'tool_use', id, name, input },
    ],
    stopReason: 'tool_use',
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}
