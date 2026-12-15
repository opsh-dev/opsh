import { EFFORT_SETTINGS, type EffortSetting } from '../schema/primitives.js';

export { EFFORT_SETTINGS, type EffortSetting };
export type ReasoningEffort = Exclude<EffortSetting, 'default'>;

export function isEffortSetting(value: string): value is EffortSetting {
  return (EFFORT_SETTINGS as readonly string[]).includes(value);
}

/** `default` means send no effort field and use the provider default. */
export function toReasoningEffort(effort: EffortSetting): ReasoningEffort | undefined {
  return effort === 'default' ? undefined : effort;
}

/** OpenAI Chat/Responses style request-body field. */
export function openAIEffortBody(
  effort: ReasoningEffort | undefined,
): { reasoning_effort?: ReasoningEffort } {
  return effort ? { reasoning_effort: effort } : {};
}

/** Anthropic Messages style effort parameter. */
export function anthropicEffortParams(
  effort: ReasoningEffort | undefined,
): { output_config?: { effort: ReasoningEffort } } {
  return effort ? { output_config: { effort } } : {};
}
