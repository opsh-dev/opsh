import { describe, expect, it } from 'vitest';
import {
  anthropicUsageOf,
  buildAnthropicMessages,
  buildAnthropicSystem,
  buildAnthropicTools,
} from '../../src/llm/anthropic.js';
import type { LLMRequest } from '../../src/llm/types.js';

const request: LLMRequest = {
  system: 'be careful',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'check disk' }] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'checking' },
        { type: 'tool_use', id: 'call_1', name: 'run_command', input: { command: 'df -h' } },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok' }],
    },
  ],
  tools: [
    {
      name: 'run_command',
      description: 'run',
      input_schema: { type: 'object', properties: { command: { type: 'string' } } },
    },
  ],
  maxTokens: 128,
};

describe('Anthropic prompt caching', () => {
  it('adds a cache breakpoint to the system prompt', () => {
    expect(buildAnthropicSystem('be careful', true)).toEqual([
      { type: 'text', text: 'be careful', cache_control: { type: 'ephemeral' } },
    ]);
    expect(buildAnthropicSystem('be careful', false)).toBe('be careful');
  });

  it('caches the last tool definition', () => {
    const tools = buildAnthropicTools(request, true);
    expect(tools[0]).toMatchObject({ name: 'run_command', cache_control: { type: 'ephemeral' } });
    expect(buildAnthropicTools(request, false)[0]).not.toHaveProperty('cache_control');
  });

  it('caches the newest message block', () => {
    const messages = buildAnthropicMessages(request.messages, true);
    expect(messages[messages.length - 1]?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'call_1',
        content: 'ok',
        cache_control: { type: 'ephemeral' },
      },
    ]);
    const uncached = buildAnthropicMessages(request.messages, false);
    expect(uncached[uncached.length - 1]?.content).toEqual([
      { type: 'tool_result', tool_use_id: 'call_1', content: 'ok' },
    ]);
  });

  it('normalizes cache tokens into total input usage', () => {
    expect(
      anthropicUsageOf({
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 3,
      } as never),
    ).toEqual({
      inputTokens: 15,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
    });
  });
});
