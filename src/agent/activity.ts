import type { TaskActivity } from '../core/types.js';

/** Bound reasoning/narrative kept for the restored transcript. */
const MAX_ACTIVITY_TEXT = 2_000;
/** Matches the session schema so normal turns restore their full trace. */
const MAX_ACTIVITY_STEPS = 200;

/**
 * Collects the reasoning and narrative a task shows in its execution summary.
 *
 * The recorder owns the streaming buffers, so a model turn can feed deltas as
 * they arrive and `runTask` only decides when the turn is complete. Entries are
 * bounded so a long task cannot grow the saved record without limit.
 */
export class ActivityRecorder {
  readonly steps: TaskActivity[];
  private thinkingBuffer = '';
  private thinkingStartedAt?: number;
  private thinkingDuration?: number;
  private assistantBuffer = '';

  constructor(steps: TaskActivity[] = []) {
    this.steps = steps;
  }

  /** Append a streamed assistant text delta. */
  text(delta: string): void {
    // The first text after reasoning closes the thinking timer for display.
    if (
      this.thinkingBuffer &&
      this.thinkingDuration === undefined &&
      this.thinkingStartedAt !== undefined
    ) {
      this.thinkingDuration = Math.max(0, Date.now() - this.thinkingStartedAt);
    }
    this.assistantBuffer += delta;
  }

  /** Append a streamed reasoning delta. */
  thinking(delta: string): void {
    if (!this.thinkingBuffer.trim()) {
      this.thinkingStartedAt = Date.now();
      this.thinkingDuration = undefined;
    }
    this.thinkingBuffer += delta;
  }

  /**
   * Push the completed reasoning and, when the turn called tools, the narrative
   * that preceded them. A turn without tools keeps its text as the final answer
   * instead of an execution step. Buffers reset either way.
   */
  finishTurn(hasToolUses: boolean): void {
    this.flushBuffers(hasToolUses);
    this.reset();
  }

  /**
   * Flush a turn that stopped mid-stream (for example an operator cancel) so
   * any partial reasoning and answer remain in the saved trace.
   */
  finishInterrupted(): void {
    this.flushBuffers(true);
    this.reset();
  }

  private flushBuffers(includeAssistant: boolean): void {
    if (this.thinkingBuffer.trim()) {
      const duration =
        this.thinkingDuration ??
        (this.thinkingStartedAt !== undefined ? Math.max(0, Date.now() - this.thinkingStartedAt) : undefined);
      this.add('thinking', this.thinkingBuffer, duration);
    }
    if (includeAssistant && this.assistantBuffer.trim()) {
      this.add('assistant', this.assistantBuffer);
    }
  }

  private reset(): void {
    this.thinkingBuffer = '';
    this.thinkingStartedAt = undefined;
    this.thinkingDuration = undefined;
    this.assistantBuffer = '';
  }

  /** Reserve a tool step; the tool event fills its label in later. */
  tool(callId: string): void {
    if (this.steps.length >= MAX_ACTIVITY_STEPS) return;
    this.steps.push({ kind: 'tool', callId });
  }

  private add(kind: 'thinking' | 'assistant', text: string, durationMs?: number): void {
    const clean = text.trim();
    if (!clean || this.steps.length >= MAX_ACTIVITY_STEPS) return;
    this.steps.push({
      kind,
      text: clean.slice(0, MAX_ACTIVITY_TEXT),
      ...(kind === 'thinking' && durationMs !== undefined ? { durationMs } : {}),
    });
  }
}
