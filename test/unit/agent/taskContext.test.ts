import { describe, expect, it } from 'vitest';
import { TaskContext } from '../../../src/agent/taskContext.js';
import { estimateMessagesChars, isCheckpointMessage } from '../../../src/agent/compaction.js';
import { policyFromConfig } from '../../../src/llm/retry.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { MockLLMProvider, textResponse } from '../../support/mockProvider.js';
import type { LLMMessage } from '../../../src/llm/types.js';
import type { AgentEvent } from '../../../src/agent/types.js';

function message(role: 'user' | 'assistant', text: string): LLMMessage {
  return { role, content: [{ type: 'text', text }] };
}

function toolRound(index: number, size: number): LLMMessage[] {
  const id = `call-${index}`;
  return [
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id, name: 'read_file', input: { path: `/var/log/app-${index}.log` } }],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: id, tool_name: 'read_file', content: 'z'.repeat(size) },
      ],
    },
  ];
}

function options(overrides: {
  messages: LLMMessage[];
  provider?: MockLLMProvider;
  maxContextChars?: number;
  contextWindow?: number;
  events?: AgentEvent[];
  usage?: Array<{ primary?: boolean; emit?: boolean }>;
}) {
  const provider = overrides.provider ?? new MockLLMProvider(() => textResponse('short checkpoint'));
  return {
    provider,
    context: new TaskContext({
      system: 'system',
      toolsChars: 0,
      messages: overrides.messages,
      provider,
      signal: new AbortController().signal,
      policy: policyFromConfig(),
      redactor: new Redactor(),
      emit: (event) => overrides.events?.push(event),
      onUsage: (_usage, primary, emit) => overrides.usage?.push({ primary, emit }),
      isRunning: () => true,
      maxTokens: 1_024,
      ...(overrides.maxContextChars !== undefined
        ? { maxContextChars: overrides.maxContextChars }
        : {}),
      ...(overrides.contextWindow !== undefined
        ? { contextWindow: overrides.contextWindow }
        : {}),
    }),
  };
}

describe('TaskContext', () => {
  it('leaves a history that fits untouched and starts no request', async () => {
    const { context, provider } = options({
      messages: [message('user', 'check disk')],
      maxContextChars: 100_000,
    });
    await context.prepareForCall(false);
    expect(context.messages).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
  });

  it('measures the request including the system prompt and tool schema', () => {
    const { context } = options({ messages: [message('user', 'hello')], maxContextChars: 100_000 });
    expect(context.measureRequest()).toBe(6 + 5);
  });

  it('compacts older tool output under the character budget', async () => {
    const messages = [
      message('user', 'inspect the logs'),
      ...toolRound(1, 5_000),
      ...toolRound(2, 5_000),
      ...toolRound(3, 5_000),
    ];
    const { context } = options({ messages, maxContextChars: 1_000 });
    const before = estimateMessagesChars(context.messages);
    await context.prepareForCall(false);
    expect(estimateMessagesChars(context.messages)).toBeLessThan(before);
  });

  it('summarizes older turns into a checkpoint on a tight window', async () => {
    const messages: LLMMessage[] = [];
    for (let index = 0; index < 8; index++) {
      messages.push(message('user', `u${index} `.repeat(1_000)));
      messages.push(message('assistant', `a${index} `.repeat(1_000)));
    }
    const usage: Array<{ primary?: boolean; emit?: boolean }> = [];
    const { context, provider } = options({ messages, contextWindow: 8_192, usage });

    await context.prepareForCall(false);

    expect(isCheckpointMessage(context.messages[0]!)).toBe(true);
    expect(context.messages.length).toBeLessThan(messages.length);
    expect(provider.requests).toHaveLength(1);
    expect(usage).toHaveLength(1);
    expect(usage[0]?.primary).toBe(false);
  });

  it('shrinks the history aggressively after an overflow', async () => {
    const messages = [
      message('user', 'inspect the logs'),
      ...toolRound(1, 5_000),
      ...toolRound(2, 5_000),
      ...toolRound(3, 5_000),
    ];
    const { context } = options({ messages, maxContextChars: 1_000 });
    const before = estimateMessagesChars(context.messages);
    await expect(context.recoverOverflow()).resolves.toBe(true);
    expect(estimateMessagesChars(context.messages)).toBeLessThan(before);
  });

  it('appends without replacing the array identity', () => {
    const { context } = options({ messages: [message('user', 'start')], maxContextChars: 100_000 });
    const history = context.messages;
    context.append(message('assistant', 'next'));
    expect(context.messages).toBe(history);
    expect(context.messages.at(-1)).toMatchObject({ role: 'assistant' });
  });
});
