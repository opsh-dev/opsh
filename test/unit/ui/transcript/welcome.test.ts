import { describe, expect, it } from 'vitest';
import type { UIState } from '../../../../src/ui/state.js';
import { welcomeInfo } from '../../../../src/ui/transcript/welcome.js';

const hosts = [{}, {}] as unknown as UIState['hosts'];

describe('welcome info', () => {
  it('omits the model label until a model is configured', () => {
    expect(
      welcomeInfo({
        modelId: '',
        modelLabel: '(no model configured)',
        hosts: [],
        targetHosts: [],
      }),
    ).toEqual({ hostCount: 0, targetCount: 0 });
  });

  it('reports the short model label, host count, and targeted hosts', () => {
    expect(
      welcomeInfo({
        modelId: 'claude',
        modelLabel: 'Claude · anthropic/claude-sonnet',
        hosts,
        targetHosts: ['web-01'],
      }),
    ).toEqual({ modelLabel: 'Claude', hostCount: 2, targetCount: 1 });
  });
});
