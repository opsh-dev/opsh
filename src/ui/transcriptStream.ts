import path from 'node:path';
import type { AgentEvent } from '../core/agent.js';
import type { TaskRecord } from '../core/types.js';
import type { ToolResult, ToolStreamEvent } from '../tools/executor.js';
import type { Tone } from './format.js';
import type { UIState } from './state.js';
import type { TranscriptItem } from './types.js';

export interface TranscriptStreamDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  auditPath: () => string;
  tasksDir: () => string;
}

/**
 * Turns agent and tool events into transcript items: streaming assistant and
 * thinking blocks, grouped per-host output, plans, and task summaries.
 */
export class TranscriptStream {
  private currentTask?: TaskRecord;
  private streamingAssistantId?: string;
  private streamingThinkingId?: string;
  private activeToolId?: string;
  private directUserItemId?: string;

  constructor(private readonly deps: TranscriptStreamDeps) {}

  setCurrentTask(task: TaskRecord | undefined): void {
    this.currentTask = task;
  }

  setDirectUserItem(id: string | undefined): void {
    this.directUserItemId = id;
  }

  /** Clear all in-flight streaming state, for example on reset or a new task. */
  resetStreaming(): void {
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    this.activeToolId = undefined;
    this.directUserItemId = undefined;
  }

  handleAgentEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'task-start': {
        this.currentTask = event.task;
        this.resetStreaming();
        break;
      }
      case 'assistant-text': {
        if (this.streamingThinkingId) this.closeStreamingText('thinking');
        this.appendStreamingText('assistant', event.text);
        break;
      }
      case 'thinking-text': {
        if (this.streamingAssistantId) this.closeStreamingText('assistant');
        this.appendStreamingText('thinking', event.text);
        break;
      }
      case 'tool-event':
        this.finishStreamingItems();
        this.handleToolEvent(event.event);
        break;
      case 'plan':
        this.upsertPlan(event.plan.text, event.plan.status);
        break;
      case 'usage':
        this.deps.update({
          usage: {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            costUsd: event.costUsd,
            ...(event.cacheReadTokens ? { cacheReadTokens: event.cacheReadTokens } : {}),
            ...(event.cacheWriteTokens ? { cacheWriteTokens: event.cacheWriteTokens } : {}),
          },
        });
        break;
      case 'notice':
        this.deps.notice(event.message);
        break;
      case 'error':
        this.deps.error(event.message);
        break;
      case 'task-end': {
        this.finishStreamingItems();
        const transcript = [...this.deps.getState().transcript];
        if (event.task.plan) this.upsertPlan(event.task.plan.text, event.task.plan.status);
        transcript.push({
          id: this.deps.nextTranscriptId(),
          kind: 'summary',
          text: event.task.summary ?? '(no summary)',
          at: Date.now(),
          status: event.task.status,
        });
        this.deps.update({ transcript, taskRunning: false });
        this.deps.notice(
          `Task ${event.task.id} saved to ${this.deps.auditPath()} and ${path.join(this.deps.tasksDir(), `${event.task.id}.json`)}`,
          'info',
        );
        this.activeToolId = undefined;
        this.directUserItemId = undefined;
        break;
      }
    }
  }

  private appendStreamingText(kind: 'assistant' | 'thinking', text: string): void {
    const transcript = [...this.deps.getState().transcript];
    const id = kind === 'assistant' ? this.streamingAssistantId : this.streamingThinkingId;
    const existing = id ? transcript.find((entry) => entry.id === id) : undefined;
    let item:
      | Extract<TranscriptItem, { kind: 'assistant' }>
      | Extract<TranscriptItem, { kind: 'thinking' }>
      | undefined = existing && existing.kind === kind ? existing : undefined;

    if (!item) {
      const itemId = this.deps.nextTranscriptId();
      if (kind === 'assistant') {
        item = {
          id: itemId,
          kind: 'assistant',
          text,
          at: Date.now(),
          streaming: true,
          taskId: this.currentTask?.id,
        };
        this.streamingAssistantId = itemId;
      } else {
        item = {
          id: itemId,
          kind: 'thinking',
          text,
          at: Date.now(),
          streaming: true,
          taskId: this.currentTask?.id,
        };
        this.streamingThinkingId = itemId;
      }
      transcript.push(item);
    } else {
      const index = transcript.indexOf(existing!);
      item = { ...item, text: item.text + text };
      transcript[index] = item;
    }

    this.deps.update({ transcript });
  }

  private closeStreamingText(kind: 'assistant' | 'thinking'): void {
    const id = kind === 'assistant' ? this.streamingAssistantId : this.streamingThinkingId;
    if (!id) return;
    const transcript = this.deps.getState().transcript.map((item) =>
      item.id === id && (item.kind === 'assistant' || item.kind === 'thinking') && item.streaming
        ? { ...item, streaming: false }
        : item,
    );
    if (kind === 'assistant') this.streamingAssistantId = undefined;
    else this.streamingThinkingId = undefined;
    this.deps.update({ transcript });
  }

  private finishStreamingItems(): void {
    if (!this.streamingAssistantId && !this.streamingThinkingId) return;
    const assistantId = this.streamingAssistantId;
    const thinkingId = this.streamingThinkingId;
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    const transcript = this.deps.getState().transcript.map((item) =>
      (item.kind === 'assistant' || item.kind === 'thinking') &&
      item.streaming &&
      (item.id === assistantId || item.id === thinkingId)
        ? { ...item, streaming: false }
        : item,
    );
    this.deps.update({ transcript });
  }

  private handleToolEvent(event: ToolStreamEvent): void {
    switch (event.type) {
      case 'tool-start': {
        const risk = /^(read-only|modifying|destructive):/.exec(event.summary)?.[1];
        const id = this.deps.nextTranscriptId();
        this.activeToolId = id;
        const directId = this.directUserItemId;
        this.directUserItemId = undefined;
        const directItem = directId
          ? this.deps.getState().transcript.find((item) => item.id === directId)
          : undefined;
        const userCommand = directItem?.kind === 'user' ? directItem.text : undefined;
        const transcript = directId
          ? this.deps.getState().transcript.filter((item) => item.id !== directId)
          : [...this.deps.getState().transcript];
        transcript.push({
          id,
          kind: 'tool',
          text: event.summary,
          at: Date.now(),
          ...(risk ? { risk } : {}),
          tool: event.name,
          hosts: event.hosts,
          ...(directId ? { byUser: true } : {}),
          ...(userCommand ? { userCommand } : {}),
        });
        this.deps.update({ transcript });
        break;
      }
      case 'host-start': {
        this.deps.addTranscript({
          id: this.deps.nextTranscriptId(),
          kind: 'host-output',
          at: Date.now(),
          host: event.host,
          command: event.command ?? event.name,
          stdout: '',
          stderr: '',
          status: 'running',
          exitCode: null,
          durationMs: 0,
          collapsed: false,
          ...(this.activeToolId ? { toolId: this.activeToolId } : {}),
        });
        break;
      }
      case 'host-data': {
        const transcript = [...this.deps.getState().transcript];
        for (let i = transcript.length - 1; i >= 0; i--) {
          const item = transcript[i]!;
          if (
            item.kind === 'host-output' &&
            item.host === event.host &&
            item.status === 'running' &&
            (!item.toolId || item.toolId === this.activeToolId)
          ) {
            const updated = {
              ...item,
              stdout: event.stream === 'stdout' ? item.stdout + event.chunk : item.stdout,
              stderr: event.stream === 'stderr' ? item.stderr + event.chunk : item.stderr,
            };
            transcript[i] = updated;
            break;
          }
        }
        this.deps.update({ transcript });
        break;
      }
      case 'host-complete': {
        const transcript = [...this.deps.getState().transcript];
        let matched = false;
        for (let i = transcript.length - 1; i >= 0; i--) {
          const item = transcript[i]!;
          if (
            item.kind === 'host-output' &&
            item.host === event.result.host &&
            item.status === 'running' &&
            (!item.toolId || item.toolId === this.activeToolId)
          ) {
            const status: 'ok' | 'failed' | 'timeout' | 'skipped' = event.result.skipped
              ? 'skipped'
              : event.result.timedOut
                ? 'timeout'
                : event.result.exitCode === 0
                  ? 'ok'
                  : 'failed';
            transcript[i] = {
              ...item,
              status,
              exitCode: event.result.exitCode,
              durationMs: event.result.durationMs,
              stdout: event.result.stdout || item.stdout,
              stderr: event.result.stderr || item.stderr,
              ...(event.result.skipReason ? { skippedReason: event.result.skipReason } : {}),
              ...(event.result.error ? { error: event.result.error } : {}),
              ...(!event.result.skipped && event.result.exitCode !== null
                ? { exitCode: event.result.exitCode }
                : {}),
            };
            matched = true;
            break;
          }
        }
        if (!matched) {
          const status = event.result.skipped
            ? 'skipped'
            : event.result.timedOut
              ? 'timeout'
              : event.result.exitCode === 0
                ? 'ok'
                : 'failed';
          transcript.push({
            id: this.deps.nextTranscriptId(),
            kind: 'host-output',
            at: Date.now(),
            host: event.result.host,
            command: event.result.command,
            stdout: event.result.stdout,
            stderr: event.result.stderr,
            status,
            exitCode: event.result.exitCode,
            durationMs: event.result.durationMs,
            collapsed: false,
            ...(this.activeToolId ? { toolId: this.activeToolId } : {}),
            ...(event.result.skipReason ? { skippedReason: event.result.skipReason } : {}),
            ...(event.result.error ? { error: event.result.error } : {}),
          });
        }
        this.deps.update({ transcript });
        break;
      }
      case 'blocked':
        this.applyBlocked(event.name, event.reason, event.hosts);
        break;
      case 'tool-result': {
        const hadGroup = Boolean(this.activeToolId);
        this.reconcileToolResults(event.result);
        // Results with a tool block are self-explanatory. Keep a compact
        // notice for tools that never emitted a tool-start event.
        if (!hadGroup) {
          this.deps.notice(
            `${event.result.tool}: ${event.result.summary}`,
            event.result.ok ? 'info' : 'warn',
          );
        }
        this.activeToolId = undefined;
        break;
      }
      case 'plan':
        this.upsertPlan(event.plan.text, event.plan.status);
        break;
    }
  }

  /**
   * Reflect a blocked command or write as host sections in the current tool
   * block. When no tool block exists (validation failures), use a plain error
   * notice instead. This keeps the block contiguous and removes the need for a
   * separate notice that would split grouped output.
   */
  private applyBlocked(name: string, reason: string, hosts: readonly string[]): void {
    if (!this.activeToolId) {
      this.deps.error(`Blocked ${name}: ${reason}`);
      return;
    }
    const toolId = this.activeToolId;
    const transcript = [...this.deps.getState().transcript];
    let changed = false;
    for (const host of hosts) {
      let matched = false;
      for (let i = transcript.length - 1; i >= 0; i--) {
        const item = transcript[i]!;
        if (item.kind === 'host-output' && item.host === host && item.toolId === toolId) {
          transcript[i] = {
            ...item,
            status: 'blocked',
            skippedReason: reason,
          };
          matched = true;
          changed = true;
          break;
        }
      }
      if (!matched) {
        transcript.push({
          id: this.deps.nextTranscriptId(),
          kind: 'host-output',
          at: Date.now(),
          host,
          command: name,
          stdout: '',
          stderr: '',
          status: 'blocked',
          exitCode: null,
          durationMs: 0,
          collapsed: false,
          toolId,
          skippedReason: reason,
        });
        changed = true;
      }
    }
    if (changed) this.deps.update({ transcript });
  }

  /**
   * Some tools (notably read_file and write_file) stream host-start events but
   * do not emit host-complete. Reconcile their running blocks with the final
   * tool result so transcripts never stay stuck on "running".
   */
  private reconcileToolResults(result: ToolResult): void {
    if (!this.activeToolId) return;
    const toolId = this.activeToolId;
    const transcript = [...this.deps.getState().transcript];
    let changed = false;
    for (const hostResult of result.results) {
      let matched = false;
      for (let i = transcript.length - 1; i >= 0; i--) {
        const item = transcript[i]!;
        if (item.kind === 'host-output' && item.host === hostResult.host && item.toolId === toolId) {
          transcript[i] = {
            ...item,
            status: hostResult.status,
            exitCode: hostResult.exitCode,
            durationMs: hostResult.durationMs,
            stdout: hostResult.stdout || item.stdout,
            stderr: hostResult.stderr || item.stderr,
            ...(hostResult.skippedReason ? { skippedReason: hostResult.skippedReason } : {}),
            ...(hostResult.error ? { error: hostResult.error } : {}),
          };
          matched = true;
          changed = true;
          break;
        }
      }
      if (!matched) {
        transcript.push({
          id: this.deps.nextTranscriptId(),
          kind: 'host-output',
          at: Date.now(),
          host: hostResult.host,
          command: result.tool,
          stdout: hostResult.stdout,
          stderr: hostResult.stderr,
          status: hostResult.status,
          exitCode: hostResult.exitCode,
          durationMs: hostResult.durationMs,
          collapsed: false,
          toolId,
          ...(hostResult.skippedReason ? { skippedReason: hostResult.skippedReason } : {}),
          ...(hostResult.error ? { error: hostResult.error } : {}),
        });
        changed = true;
      }
    }
    if (changed) this.deps.update({ transcript });
  }

  private upsertPlan(text: string, status: string): void {
    const transcript = [...this.deps.getState().transcript];
    const index = transcript.findIndex((item) => item.kind === 'plan' && item.text === text);
    if (index >= 0) {
      transcript[index] = { ...(transcript[index] as Extract<TranscriptItem, { kind: 'plan' }>), status };
    } else {
      transcript.push({
        id: this.deps.nextTranscriptId(),
        kind: 'plan',
        text,
        at: Date.now(),
        status,
      });
    }
    this.deps.update({ transcript });
  }
}
