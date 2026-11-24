import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../../../src/agent/systemPrompt.js';

describe('system prompt', () => {
  it.each([true, false])('asks for simple, separate commands (readOnly: %s)', (readOnly) => {
    const prompt = buildSystemPrompt({
      targetExpression: 'web1',
      targetHosts: ['web1'],
      hosts: [],
      planFirst: !readOnly,
      readOnly,
    });
    const workflow = prompt.slice(prompt.indexOf('WORKFLOW:'));
    expect(workflow).toContain('fewest, simplest commands');
    expect(workflow).toContain('Put one command in each run_command call.');
  });
});
