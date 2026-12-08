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

  it('adds local-only guidance when no host is selected', () => {
    const prompt = buildSystemPrompt({
      targetExpression: 'manual',
      targetHosts: [],
      hosts: [],
      planFirst: true,
      readOnly: false,
      workspaceRoot: '/work/project',
    });
    expect(prompt).toContain('LOCAL-ONLY TASK');
    expect(prompt).toContain('/work/project');
    expect(prompt).toContain('write_file');
    expect(prompt).toContain('scope "local"');
    expect(prompt).toContain('/target');
    expect(prompt).not.toContain('Put one command in each run_command call.');
  });
});
