import { describe, expect, it } from 'vitest';
import { BTW_SYSTEM_PROMPT, btwMessages } from '../../../src/agent/btw.js';
import type { LLMMessage } from '../../../src/llm/types.js';

const context: LLMMessage[] = [
  { role: 'user', content: [{ type: 'text', text: 'Check nginx on web-01.' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'nginx is active.' }] },
];

describe('/btw prompt', () => {
  it('appends the side question to the existing context', () => {
    const messages = btwMessages(context, 'Why did step 2 fail?');
    expect(messages).toHaveLength(3);
    expect(messages[2]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Why did step 2 fail?' }],
    });
  });

  it('does not mutate the supplied context', () => {
    const before = structuredClone(context);
    btwMessages(context, 'What changed?');
    expect(context).toEqual(before);
  });

  it('instructs the model to stay out of the main conversation', () => {
    expect(BTW_SYSTEM_PROMPT).toContain('not part of the conversation');
    expect(BTW_SYSTEM_PROMPT).toContain('Do not call tools');
  });
});
