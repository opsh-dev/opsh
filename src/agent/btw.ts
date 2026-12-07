import type { LLMMessage } from '../llm/types.js';

/**
 * A `/btw` question is answered from the current session context but is not
 * recorded in that context. The prompt makes the side-channel nature explicit
 * so the model does not propose tool calls or claim to have changed anything.
 */
export const BTW_SYSTEM_PROMPT = [
  'You answer a quick side question about the current opsh session.',
  'Use only the conversation context supplied with the question.',
  'Do not call tools, do not propose commands, and do not change the plan, target, or policy.',
  'If the context does not answer the question, say so briefly.',
  'Answer concisely in Markdown. This answer is not part of the conversation and will not affect later prompts.',
].join(' ');

export function btwMessages(
  context: readonly LLMMessage[],
  question: string,
): LLMMessage[] {
  return [
    ...context,
    { role: 'user', content: [{ type: 'text', text: question }] },
  ];
}
