export const EFFORT_SETTINGS = ['default', 'low', 'medium', 'high'] as const;

export type EffortSetting = (typeof EFFORT_SETTINGS)[number];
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
