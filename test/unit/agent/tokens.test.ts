import { describe, expect, it } from 'vitest';
import {
  calibrateCharsPerToken,
  DEFAULT_CHARS_PER_TOKEN,
  estimateRequestChars,
  estimateTokens,
  MAX_CHARS_PER_TOKEN,
  MIN_CHARS_PER_TOKEN,
  promptBudget,
  tokensToChars,
} from '../../../src/agent/tokens.js';
import type { LLMMessage, LLMToolDefinition } from '../../../src/llm/types.js';

const user = (text: string): LLMMessage => ({ role: 'user', content: [{ type: 'text', text }] });

describe('promptBudget', () => {
  it('reserves output room and a buffer inside a large window', () => {
    const budget = promptBudget(200_000, 8_192);
    expect(budget.bufferTokens).toBe(30_000);
    expect(budget.reservedOutputTokens).toBe(8_192);
    expect(budget.promptTokens).toBe(161_808);
  });

  it('leaves a usable prompt on a small window', () => {
    const budget = promptBudget(12_000, 4_096);
    expect(budget.promptTokens).toBe(6_104);
    expect(budget.bufferTokens).toBe(1_800);
    expect(budget.reservedOutputTokens).toBe(4_096);
  });

  it('clamps a response cap that would starve the prompt', () => {
    const budget = promptBudget(4_096, 8_192);
    expect(budget.reservedOutputTokens).toBeLessThanOrEqual(
      budget.contextWindow - budget.bufferTokens - 1_024,
    );
    expect(budget.promptTokens).toBeGreaterThanOrEqual(1_024);
  });
});

describe('token estimation', () => {
  it('counts the system prompt, tools, and messages', () => {
    const tools: LLMToolDefinition[] = [
      {
        name: 'run_command',
        description: 'Run a command',
        input_schema: { type: 'object', properties: { command: { type: 'string' } } },
      },
    ];
    const chars = estimateRequestChars('system', [user('hello')], tools);
    expect(chars).toBeGreaterThan('systemhello'.length);
    expect(chars).toBe(JSON.stringify(tools).length + 'systemhello'.length);
  });

  it('round-trips between tokens and characters', () => {
    expect(estimateTokens(tokensToChars(1_000, 4), 4)).toBe(1_000);
  });

  it('calibrates from provider usage but stays in range', () => {
    expect(calibrateCharsPerToken(4_000, 1_000)).toBe(4);
    expect(calibrateCharsPerToken(10, 1_000)).toBe(MIN_CHARS_PER_TOKEN);
    expect(calibrateCharsPerToken(10_000, 100)).toBe(MAX_CHARS_PER_TOKEN);
    expect(calibrateCharsPerToken(4_000, 0)).toBe(DEFAULT_CHARS_PER_TOKEN);
  });
});
