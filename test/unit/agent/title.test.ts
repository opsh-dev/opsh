import { describe, expect, it, vi } from 'vitest';
import {
  MAX_SESSION_TITLE_CHARS,
  buildTitlePrompt,
  cleanSessionTitle,
  generateSessionTitle,
} from '../../../src/agent/title.js';
import type { LLMProvider, LLMRequest } from '../../../src/llm/types.js';

function provider(text: string, requests: LLMRequest[] = []): LLMProvider {
  return {
    name: 'test',
    model: 'test',
    async stream(request) {
      requests.push(request);
      return {
        content: [{ type: 'text', text }],
        stopReason: 'stop',
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
}

describe('session titles', () => {
  it('asks for one title with no tools and a low output budget', async () => {
    const requests: LLMRequest[] = [];
    const title = await generateSessionTitle(provider('  Fix nginx\nignored', requests), {
      prompt: 'nginx keeps running out of workers',
      reasoningEffort: 'low',
    });

    expect(title).toBe('Fix nginx');
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.tools).toEqual([]);
    expect(request.maxTokens).toBe(128);
    expect(request.reasoningEffort).toBe('low');
    expect(request.temperature).toBe(0.2);
    expect(request.system).toContain('title');
    expect(request.messages[0]?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('nginx keeps running out of workers'),
    });
  });

  it('bounds the first message sent to the title model', () => {
    const prompt = buildTitlePrompt('x'.repeat(3_000));
    expect(prompt).toContain('x'.repeat(1_000));
    expect(prompt.length).toBeLessThan(2_100);
    expect(buildTitlePrompt('check\u009bdisk')).not.toContain('\u009b');
  });

  it('takes the first usable line and strips framing', () => {
    expect(cleanSessionTitle('Title: **Fix nginx**\nExtra commentary')).toBe('Fix nginx');
    expect(cleanSessionTitle('```\n# Check disk usage.\n```')).toBe('Check disk usage');
    expect(cleanSessionTitle('"Rotate logs"')).toBe('Rotate logs');
    expect(cleanSessionTitle('   ')).toBeUndefined();
    expect(cleanSessionTitle('Title:')).toBeUndefined();
    expect(cleanSessionTitle('Fix \u009b2Jnginx')).toBe('Fix 2Jnginx');
    expect(cleanSessionTitle('\u0080\u009f')).toBeUndefined();
  });

  it('caps a title without splitting characters', () => {
    const title = cleanSessionTitle('😀'.repeat(80))!;
    expect(Array.from(title)).toHaveLength(MAX_SESSION_TITLE_CHARS);
    expect(title.endsWith('…')).toBe(true);
    expect(title.isWellFormed()).toBe(true);
  });

  it('keeps the session untitled when the model fails or is cancelled', async () => {
    const failing: LLMProvider = {
      name: 'test',
      model: 'test',
      async stream() {
        throw new Error('provider unavailable');
      },
    };
    await expect(generateSessionTitle(failing, { prompt: 'check disk' })).resolves.toBeUndefined();

    const stream = vi.fn(provider('never').stream);
    const controller = new AbortController();
    controller.abort();
    await expect(
      generateSessionTitle({ ...provider('ignored'), stream }, {
        prompt: 'check disk',
        signal: controller.signal,
      }),
    ).resolves.toBeUndefined();
    expect(stream).not.toHaveBeenCalled();
  });
});
