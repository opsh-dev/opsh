import type {
  LLMContentBlock,
  LLMProvider,
  LLMToolDefinition,
  LLMUsage,
} from '../llm/types.js';
import { LLMError } from '../llm/errors.js';
import { runModelCall, type LLMRetryPolicy, type RetryInfo } from '../llm/retry.js';
import type { ReasoningEffort } from '../llm/effort.js';
import type { Redactor } from '../safety/redaction.js';
import type { ActivityRecorder } from './activity.js';
import type { TaskContext } from './taskContext.js';
import type { AgentEvent } from './types.js';

/** A single context overflow may need one compaction; allow a second for a poor estimate. */
const MAX_OVERFLOW_RECOVERIES = 2;

export interface ModelTurnOptions {
  provider: LLMProvider;
  system: string;
  tools: LLMToolDefinition[];
  maxTokens: number;
  temperature: number;
  reasoningEffort?: ReasoningEffort;
  signal: AbortSignal;
  policy: LLMRetryPolicy;
  redactor: Redactor;
  context: TaskContext;
  activity: ActivityRecorder;
  emit: (event: AgentEvent) => void;
  onRetry: (info: RetryInfo) => void;
}

export interface ModelTurnResult {
  content: LLMContentBlock[];
  /** Redacted assistant text from the final response content. */
  text: string;
  /** Redacted text deltas seen while streaming, including across retries. */
  streamedText: string;
  stopReason: string | null;
  usage: LLMUsage;
}

function textFrom(content: LLMContentBlock[]): string {
  return content
    .filter((block): block is Extract<LLMContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/**
 * Run one model call for a task and recover from a context overflow that
 * happened before any output streamed. A turn that already reached the
 * transcript is rethrown: replaying it would duplicate the output.
 */
export async function runModelTurn(options: ModelTurnOptions): Promise<ModelTurnResult> {
  const { provider, signal, redactor, context, activity, emit } = options;
  let overflowRecoveries = 0;

  for (;;) {
    const requestChars = context.measureRequest();
    let streamedOutput = false;
    let streamedText = '';
    try {
      const response = await runModelCall({
        provider,
        request: {
          system: options.system,
          messages: context.messages,
          tools: options.tools,
          maxTokens: options.maxTokens,
          temperature: options.temperature,
          ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        },
        signal,
        policy: options.policy,
        onEvent: (streamEvent) => {
          streamedOutput = true;
          if (streamEvent.type === 'text-delta') {
            const safeText = redactor.redact(streamEvent.text);
            streamedText += safeText;
            activity.text(safeText);
            emit({ type: 'assistant-text', text: safeText });
          } else if (streamEvent.type === 'thinking-delta') {
            const safeThinking = redactor.redact(streamEvent.text);
            activity.thinking(safeThinking);
            emit({ type: 'thinking-text', text: safeThinking });
          }
        },
        onRetry: options.onRetry,
      });
      context.calibrate(requestChars, response.usage.inputTokens);
      return {
        content: response.content,
        text: redactor.redact(textFrom(response.content)),
        streamedText,
        stopReason: response.stopReason,
        usage: response.usage,
      };
    } catch (caught) {
      const overflow = caught instanceof LLMError && caught.kind === 'context_overflow';
      if (
        !overflow ||
        streamedOutput ||
        signal.aborted ||
        overflowRecoveries >= MAX_OVERFLOW_RECOVERIES
      ) {
        throw caught;
      }
      overflowRecoveries++;
      const changed = await context.recoverOverflow();
      if (!changed) throw caught;
      emit({
        type: 'notice',
        message: `Context overflow: compacted the conversation and retrying (${overflowRecoveries}/${MAX_OVERFLOW_RECOVERIES}).`,
      });
    }
  }
}
