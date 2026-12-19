import type { ReasoningEffort } from '../llm/effort.js';
import type { LLMProvider } from '../llm/types.js';

/** Titles are labels for a 16-column tab and a bounded session row. */
export const MAX_SESSION_TITLE_CHARS = 48;

const MAX_PROMPT_CHARS = 2_000;
const MAX_OUTPUT_TOKENS = 128;
const TITLE_TIMEOUT_MS = 15_000;
const TITLE_SYSTEM_PROMPT =
  'You name terminal operator sessions. Reply with only a concise title of 3 to 8 words. Do not use quotes, markdown, or trailing punctuation.';

/** Keep the first request small and free of control characters. */
export function buildTitlePrompt(prompt: string): string {
  const clean = prompt
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const text = Array.from(clean).slice(0, MAX_PROMPT_CHARS).join('');
  return `Here is the operator's first message:\n\n<message>\n${text}\n</message>\n\nReply with only the title.`;
}

/** First usable line, without framing, quotes, markdown, or trailing punctuation. */
export function cleanSessionTitle(
  raw: string,
  maxChars = MAX_SESSION_TITLE_CHARS,
): string | undefined {
  let line: string | undefined;
  for (const candidate of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.startsWith('```')) continue;
    line = trimmed;
    break;
  }
  if (!line) return undefined;

  let title = line
    .replace(/^(?:title|session(?:\s+name)?)\s*[:—-]\s*/i, '')
    .replace(/^[\s#>*_`"'“”‘’]+/, '')
    .replace(/^(?:title|session(?:\s+name)?)\s*[:—-]\s*/i, '')
    .replace(/[\s*_`"'“”‘’]+$/, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.,;:!]+$/, '')
    .trim();
  if (!title) return undefined;

  const chars = Array.from(title);
  if (chars.length > maxChars) {
    title = `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
  }
  return title || undefined;
}

/**
 * Ask the active model for a short title. Failure, timeout, and cancellation
 * are silent: the session simply stays untitled and may retry on the next
 * message.
 */
export async function generateSessionTitle(
  provider: LLMProvider,
  options: {
    prompt: string;
    signal?: AbortSignal;
    reasoningEffort?: ReasoningEffort;
    maxTokens?: number;
    temperature?: number;
  },
): Promise<string | undefined> {
  if (options.signal?.aborted) return undefined;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TITLE_TIMEOUT_MS);
  const abort = (): void => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await provider.stream(
      {
        system: TITLE_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: buildTitlePrompt(options.prompt) }],
          },
        ],
        tools: [],
        maxTokens: options.maxTokens ?? MAX_OUTPUT_TOKENS,
        temperature: options.temperature ?? 0.2,
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      },
      () => {},
      controller.signal,
    );
    const text = response.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    return cleanSessionTitle(text);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
}
