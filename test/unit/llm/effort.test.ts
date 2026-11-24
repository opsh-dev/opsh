import { describe, expect, it } from 'vitest';
import {
  EFFORT_SETTINGS,
  anthropicEffortParams,
  isEffortSetting,
  openAIEffortBody,
  toReasoningEffort,
} from '../../../src/llm/effort.js';
import { AppController } from '../../../src/ui/AppController.js';

describe('reasoning effort', () => {
  it('defaults to sending no provider field', () => {
    expect(EFFORT_SETTINGS).toEqual(['default', 'low', 'medium', 'high']);
    expect(toReasoningEffort('default')).toBeUndefined();
    expect(toReasoningEffort('high')).toBe('high');
    expect(openAIEffortBody(undefined)).toEqual({});
    expect(anthropicEffortParams(undefined)).toEqual({});
  });

  it('maps effort to each provider shape', () => {
    expect(openAIEffortBody('low')).toEqual({ reasoning_effort: 'low' });
    expect(anthropicEffortParams('medium')).toEqual({ output_config: { effort: 'medium' } });
  });

  it('validates effort names', () => {
    expect(isEffortSetting('default')).toBe(true);
    expect(isEffortSetting('high')).toBe(true);
    expect(isEffortSetting('maximum')).toBe(false);
  });

  it('changes the session effort and rejects unknown values', () => {
    const controller = new AppController();
    expect(controller.getSnapshot().effort).toBe('default');

    controller.setEffort('high');
    expect(controller.getSnapshot().effort).toBe('high');

    controller.setEffort('maximum');
    expect(controller.getSnapshot().effort).toBe('high');

    controller.setEffort('default');
    expect(controller.getSnapshot().effort).toBe('default');
  });
});
