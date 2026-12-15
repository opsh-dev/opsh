import { z } from 'zod';

export const llmTextBlockSchema = z
  .object({ type: z.literal('text'), text: z.string() })
  .strict();

export const llmToolUseBlockSchema = z
  .object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.record(z.string(), z.unknown()),
    /** Provider opaque signature (Gemini thought signatures) preserved across turns. */
    thought_signature: z.string().optional(),
  })
  .strict();

export const llmToolResultBlockSchema = z
  .object({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    /** Tool name, needed by protocols (notably Gemini) that correlate by name. */
    tool_name: z.string().optional(),
    content: z.string(),
    is_error: z.boolean().optional(),
  })
  .strict();

/** Anthropic-style reasoning block. Signatures must be preserved across turns. */
export const llmThinkingBlockSchema = z
  .object({ type: z.literal('thinking'), thinking: z.string(), signature: z.string() })
  .strict();

/** Anthropic redacted reasoning block; the payload is opaque and must be preserved. */
export const llmRedactedThinkingBlockSchema = z
  .object({ type: z.literal('redacted_thinking'), data: z.string() })
  .strict();

export const llmContentBlockSchema = z.discriminatedUnion('type', [
  llmTextBlockSchema,
  llmToolUseBlockSchema,
  llmToolResultBlockSchema,
  llmThinkingBlockSchema,
  llmRedactedThinkingBlockSchema,
]);

export const llmMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.array(llmContentBlockSchema),
  })
  .strict();

export type LLMTextBlock = z.infer<typeof llmTextBlockSchema>;
export type LLMToolUseBlock = z.infer<typeof llmToolUseBlockSchema>;
export type LLMToolResultBlock = z.infer<typeof llmToolResultBlockSchema>;
export type LLMThinkingBlock = z.infer<typeof llmThinkingBlockSchema>;
export type LLMRedactedThinkingBlock = z.infer<typeof llmRedactedThinkingBlockSchema>;
export type LLMContentBlock = z.infer<typeof llmContentBlockSchema>;
export type LLMMessage = z.infer<typeof llmMessageSchema>;

/**
 * Persisted session messages are bounded and exclude provider-signed thinking
 * blocks: signatures belong only to the live request that produced them.
 */
export const persistedMessageBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(200_000) }).strict(),
  z
    .object({
      type: z.literal('tool_use'),
      id: z.string().max(200),
      name: z.string().max(200),
      input: z.record(z.string(), z.unknown()),
      thought_signature: z.string().max(100_000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_result'),
      tool_use_id: z.string().max(200),
      tool_name: z.string().max(200).optional(),
      content: z.string().max(200_000),
      is_error: z.boolean().optional(),
    })
    .strict(),
]);

export const persistedMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.array(persistedMessageBlockSchema).max(400),
  })
  .strict();

export type PersistedMessageBlock = z.infer<typeof persistedMessageBlockSchema>;
export type PersistedMessage = z.infer<typeof persistedMessageSchema>;
