import type { AgentEvent } from '../../agent/engine.js';
import type { TaskRecord } from '../../core/types.js';
import type { ToolResult, ToolStreamEvent } from '../../tools/executor.js';
import type { UiTranscriptDeps } from '../controllerDeps.js';
import type { Tone } from '../format.js';
import { appendHostChunk, capHostOutput } from './hostOutput.js';
import type { AgentTurnState } from './types.js';
import type { TranscriptItem } from './types.js';

function sameText(left: string, right: string): boolean {
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
  return normalize(left) === normalize(right);
}

export interface TranscriptStreamDeps extends UiTranscriptDeps {}

/**
 * Turns agent and tool events into transcript items: streaming assistant and
 * thinking blocks, grouped per-host output, plans, and task summaries.
 */
export class TranscriptStream {
  private currentTask?: TaskRecord;
  private streamingAssistantId?: string;
  private streamingThinkingId?: string;
  private activeToolId?: string;
  private readonly activeToolIds = new Map<string, string>();
  private directUserItemId?: string;
  private directTask = false;
  private activeTurnId?: string;

  constructor(private readonly deps: TranscriptStreamDeps) {}

  setCurrentTask(task: TaskRecord | undefined): void {
    this.currentTask = task;
  }

  /**
   * Start a collapsible agent turn. The returned id must be attached to the
   * user prompt and every item the task produces.
   */
  beginTurn(id?: string): string {
    const turnId = id ?? `turn-${this.deps.nextTranscriptId()}`;
    this.directTask = false;
    this.activeTurnId = turnId;
    const turns = { ...this.deps.getState().turns };
    turns[turnId] = {
      id: turnId,
      expanded: false,
      startedAt: Date.now(),
    };
    this.deps.update({ turns, activeTurnId: turnId });
    return turnId;
  }

  /** Finish the active turn, keeping it as the Ctrl+O target. */
  finishTurn(finishedAt = Date.now()): void {
    const id = this.activeTurnId;
    if (!id) return;
    const state = this.deps.getState();
    const turn = state.turns[id];
    if (!turn || turn.finishedAt !== undefined) return;
    // A stopped turn can finish while its prompt is still open.
    const { waitingSince, ...rest } = turn;
    const waitedMs =
      (turn.waitedMs ?? 0) + (waitingSince !== undefined ? Math.max(0, finishedAt - waitingSince) : 0);
    this.deps.update({
      turns: { ...state.turns, [id]: { ...rest, finishedAt, ...(waitedMs > 0 ? { waitedMs } : {}) } },
      activeTurnId: id,
    });
  }

  private turnId(): string | undefined {
    // Direct /run commands are not agent turns, even when an earlier turn is
    // still the latest Ctrl+O target.
    return this.directTask ? undefined : this.activeTurnId;
  }

  /** Pause or resume the turn time around a prompt for the operator. */
  private setWaiting(since: number | undefined, waitedMs: number): void {
    const id = this.turnId();
    const state = this.deps.getState();
    const turn = id ? state.turns[id] : undefined;
    if (!id || !turn || turn.finishedAt !== undefined) return;
    const { waitingSince: _previous, ...rest } = turn;
    this.deps.update({
      turns: {
        ...state.turns,
        [id]: { ...rest, waitedMs, ...(since !== undefined ? { waitingSince: since } : {}) },
      },
    });
  }

  /** A reattached run started before this client did; time the turn from the task. */
  private syncTurnStart(task: TaskRecord): void {
    const id = this.turnId();
    const state = this.deps.getState();
    const turn = id ? state.turns[id] : undefined;
    const startedAt = Date.parse(task.startedAt);
    if (!id || !turn || !Number.isFinite(startedAt)) return;
    this.deps.update({ turns: { ...state.turns, [id]: { ...turn, startedAt } } });
  }

  private setRetry(retry: AgentTurnState['retry']): void {
    const id = this.turnId();
    if (!id) return;
    const state = this.deps.getState();
    const turn = state.turns[id];
    // Every stream delta clears the retry line; most have nothing to clear.
    if (!turn || (!retry && !turn.retry)) return;
    const next = { ...turn };
    if (retry) next.retry = retry;
    else delete next.retry;
    this.deps.update({ turns: { ...state.turns, [id]: next } });
  }

  /** Keep task-scoped notices inside the turn so collapsing cannot hide errors. */
  private addTurnNotice(text: string, tone: Tone): void {
    const turnId = this.turnId();
    if (!turnId) {
      if (tone === 'error') this.deps.error(text);
      else this.deps.notice(text, tone);
      return;
    }
    this.deps.addTranscript({
      id: this.deps.nextTranscriptId(),
      kind: 'notice',
      text,
      at: Date.now(),
      tone,
      turnId,
    });
  }

  setDirectUserItem(id: string | undefined): void {
    this.directUserItemId = id;
    this.directTask = id !== undefined;
  }

  /** Clear all in-flight streaming state, for example on reset or a new task. */
  resetStreaming(): void {
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    this.activeToolId = undefined;
    this.activeToolIds.clear();
    // Keep directUserItemId: `/run` sets it before the task-start event, and
    // task-start resets streaming state before the first tool starts.
  }

  handleAgentEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'task-start': {
        this.currentTask = event.task;
        if (!this.directTask && !this.activeTurnId) this.beginTurn(`turn-${event.task.id}`);
        this.syncTurnStart(event.task);
        this.setRetry(undefined);
        this.resetStreaming();
        break;
      }
      case 'task-checkpoint': {
        this.currentTask = event.task;
        break;
      }
      case 'assistant-text': {
        this.setRetry(undefined);
        if (this.streamingThinkingId) this.closeStreamingText('thinking');
        this.appendStreamingText('assistant', event.text);
        break;
      }
      case 'thinking-text': {
        this.setRetry(undefined);
        if (this.streamingAssistantId) this.closeStreamingText('assistant');
        this.appendStreamingText('thinking', event.text);
        break;
      }
      case 'tool-event':
        this.setRetry(undefined);
        this.finishStreamingItems();
        this.handleToolEvent(event.event);
        break;
      case 'plan':
        this.upsertPlan(event.plan.text, event.plan.status);
        break;
      case 'waiting':
        this.setWaiting(event.since, event.waitedMs);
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
          ...(event.contextTokens !== undefined ? { contextTokens: event.contextTokens } : {}),
        });
        break;
      case 'llm-retry':
        this.setRetry({
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          retryAt: event.retryAt,
          message: event.message,
        });
        break;
      case 'notice':
        this.addTurnNotice(event.message, 'info');
        break;
      case 'error':
        this.addTurnNotice(event.message, 'error');
        break;
      case 'task-end': {
        this.setRetry(undefined);
        this.finishStreamingItems();
        if (event.task.plan) this.upsertPlan(event.task.plan.text, event.task.plan.status);
        const transcript = [...this.deps.getState().transcript];
        const summary = event.task.summary ?? '(no summary)';
        const direct = this.directTask;
        const turnId = this.turnId();
        const lastAssistant = turnId
          ? [...transcript]
              .reverse()
              .find(
                (item): item is Extract<TranscriptItem, { kind: 'assistant' }> =>
                  item.kind === 'assistant' && item.turnId === turnId,
              )
          : undefined;
        // The streamed final answer and the task summary are the same text.
        // Keep the streamed item so the answer appears in place, without a
        // duplicate summary block.
        const duplicateAssistant = lastAssistant !== undefined && sameText(lastAssistant.text, summary);
        // A failed task emits its error as a turn notice before task-end. The
        // summary is the same text; keep the red notice and suppress the white
        // duplicate. Tasks that fail before emitting a notice still get a
        // summary because there is nothing to match here.
        const duplicateNotice = turnId
          ? transcript.some(
              (item) =>
                item.kind === 'notice' &&
                item.turnId === turnId &&
                item.tone === 'error' &&
                sameText(item.text, summary),
            )
          : false;
        const duplicate = duplicateAssistant || duplicateNotice;
        // Direct commands already render their result under the /run block;
        // a separate summary would repeat it as a free-floating reply.
        if (!duplicate && !direct) {
          transcript.push({
            id: this.deps.nextTranscriptId(),
            kind: 'summary',
            text: summary,
            at: Date.now(),
            status: event.task.status,
            ...(turnId ? { turnId } : {}),
          });
        }
        const endedAt = event.task.endedAt ? Date.parse(event.task.endedAt) : Date.now();
        if (!direct) this.finishTurn(Number.isFinite(endedAt) ? endedAt : Date.now());
        this.deps.update({ transcript, taskRunning: false });
        this.activeToolId = undefined;
        this.activeToolIds.clear();
        this.directUserItemId = undefined;
        this.directTask = false;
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
    const turnId = this.turnId();

    if (!item) {
      const itemId = this.deps.nextTranscriptId();
      if (kind === 'assistant') {
        item = {
          id: itemId,
          kind: 'assistant',
          text,
          at: Date.now(),
          streaming: true,
          ...(this.currentTask ? { taskId: this.currentTask.id } : {}),
          ...(turnId ? { turnId } : {}),
        };
        this.streamingAssistantId = itemId;
      } else {
        item = {
          id: itemId,
          kind: 'thinking',
          text,
          at: Date.now(),
          streaming: true,
          ...(this.currentTask ? { taskId: this.currentTask.id } : {}),
          ...(turnId ? { turnId } : {}),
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
    const now = Date.now();
    const transcript = this.deps.getState().transcript.map((item) => {
      if (item.id !== id || item.kind !== kind || !item.streaming) return item;
      if (item.kind === 'thinking') {
        return { ...item, streaming: false, durationMs: item.durationMs ?? Math.max(0, now - item.at) };
      }
      return { ...item, streaming: false };
    });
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
    const now = Date.now();
    const transcript = this.deps.getState().transcript.map((item) => {
      if (
        (item.kind !== 'assistant' && item.kind !== 'thinking') ||
        !item.streaming ||
        (item.id !== assistantId && item.id !== thinkingId)
      ) {
        return item;
      }
      if (item.kind === 'thinking') {
        return { ...item, streaming: false, durationMs: item.durationMs ?? Math.max(0, now - item.at) };
      }
      return { ...item, streaming: false };
    });
    this.deps.update({ transcript });
  }

  private toolIdFor(callId?: string): string | undefined {
    return callId ? this.activeToolIds.get(callId) : this.activeToolId;
  }

  private handleToolEvent(event: ToolStreamEvent): void {
    switch (event.type) {
      case 'tool-start': {
        const risk = event.risk ?? /^(read-only|modifying|destructive):/.exec(event.summary)?.[1];
        const id = this.deps.nextTranscriptId();
        this.activeToolId = id;
        if (event.callId) this.activeToolIds.set(event.callId, id);
        const directId = this.directUserItemId;
        this.directUserItemId = undefined;
        const directItem = directId
          ? this.deps.getState().transcript.find((item) => item.id === directId)
          : undefined;
        const userCommand = directItem?.kind === 'user' ? directItem.text : undefined;
        const userMode = directItem?.kind === 'user' ? directItem.mode : undefined;
        const transcript = directId
          ? this.deps.getState().transcript.filter((item) => item.id !== directId)
          : [...this.deps.getState().transcript];
        const turnId = this.turnId();
        transcript.push({
          id,
          kind: 'tool',
          text: event.summary,
          at: Date.now(),
          ...(risk ? { risk } : {}),
          ...(event.detail !== undefined ? { detail: event.detail } : {}),
          tool: event.name,
          hosts: event.hosts,
          state: 'running',
          ...(directId ? { byUser: true } : {}),
          ...(userCommand ? { userCommand } : {}),
          ...(userMode ? { userMode } : {}),
          ...(turnId ? { turnId } : {}),
        });
        this.deps.update({ transcript });
        break;
      }
      case 'host-start': {
        const toolId = this.toolIdFor(event.callId);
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
          ...(toolId ? { toolId } : {}),
          ...(this.turnId() ? { turnId: this.turnId() } : {}),
        });
        break;
      }
      case 'host-data': {
        const toolId = this.toolIdFor(event.callId);
        const transcript = [...this.deps.getState().transcript];
        for (let i = transcript.length - 1; i >= 0; i--) {
          const item = transcript[i]!;
          if (
            item.kind === 'host-output' &&
            item.host === event.host &&
            item.status === 'running' &&
            (!item.toolId || item.toolId === toolId)
          ) {
            const updated = {
              ...item,
              stdout: event.stream === 'stdout' ? appendHostChunk(item.stdout, event.chunk) : item.stdout,
              stderr: event.stream === 'stderr' ? appendHostChunk(item.stderr, event.chunk) : item.stderr,
            };
            transcript[i] = updated;
            break;
          }
        }
        this.deps.update({ transcript });
        break;
      }
      case 'host-progress': {
        const toolId = this.toolIdFor(event.callId);
        const transcript = [...this.deps.getState().transcript];
        const index = transcript.findLastIndex(
          (item) =>
            item.kind === 'host-output' &&
            item.host === event.host &&
            item.status === 'running' &&
            item.toolId === toolId,
        );
        const item = transcript[index];
        if (item?.kind !== 'host-output') break;
        transcript[index] = { ...item, progress: { done: event.done, total: event.total } };
        this.deps.update({ transcript });
        break;
      }
      case 'host-complete': {
        const toolId = this.toolIdFor(event.callId);
        const transcript = [...this.deps.getState().transcript];
        let matched = false;
        for (let i = transcript.length - 1; i >= 0; i--) {
          const item = transcript[i]!;
          if (
            item.kind === 'host-output' &&
            item.host === event.result.host &&
            item.status === 'running' &&
            (!item.toolId || item.toolId === toolId)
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
              stdout: capHostOutput(event.result.stdout || item.stdout),
              stderr: capHostOutput(event.result.stderr || item.stderr),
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
            stdout: capHostOutput(event.result.stdout),
            stderr: capHostOutput(event.result.stderr),
            status,
            exitCode: event.result.exitCode,
            durationMs: event.result.durationMs,
            collapsed: false,
            ...(toolId ? { toolId } : {}),
            ...(event.result.skipReason ? { skippedReason: event.result.skipReason } : {}),
            ...(event.result.error ? { error: event.result.error } : {}),
            ...(this.turnId() ? { turnId: this.turnId() } : {}),
          });
        }
        this.deps.update({ transcript });
        break;
      }
      case 'blocked':
        this.applyBlocked(event.name, event.reason, event.hosts, event.callId);
        break;
      case 'tool-result': {
        const toolId = this.toolIdFor(event.callId);
        const hadGroup = Boolean(toolId);
        this.reconcileToolResults(event.result, toolId);
        // Results with host output are self-explanatory. Keep a compact notice
        // for tools that never emitted a tool-start event, and for failures
        // with no host sections so validation and plan-mode reasons stay visible.
        if (!hadGroup) {
          this.deps.notice(
            `${event.result.tool}: ${event.result.summary}`,
            event.result.ok ? 'info' : 'warn',
          );
        } else if (!event.result.ok && event.result.results.length === 0) {
          const firstLine = event.result.summary.split('\n')[0]?.trim() ?? '';
          const detail = firstLine.length > 240 ? `${firstLine.slice(0, 239)}…` : firstLine;
          this.addTurnNotice(`${event.result.tool}: ${detail}`, 'warn');
        }
        if (toolId) {
          const transcript = [...this.deps.getState().transcript];
          const index = transcript.findIndex((item) => item.kind === 'tool' && item.id === toolId);
          if (index >= 0) {
            const tool = transcript[index] as Extract<TranscriptItem, { kind: 'tool' }>;
            const resultHosts = [...new Set(event.result.results.map((result) => result.host))];
            const hosts = tool.hosts && tool.hosts.length > 0 ? tool.hosts : resultHosts;
            transcript[index] = {
              ...tool,
              ok: event.result.ok,
              state: event.result.ok ? 'ok' : 'failed',
              ...(hosts.length > 0 ? { hosts } : {}),
            };
            this.deps.update({ transcript });
          }
        }
        if (event.callId) this.activeToolIds.delete(event.callId);
        if (!event.callId || this.activeToolId === toolId) this.activeToolId = undefined;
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
  private applyBlocked(
    name: string,
    reason: string,
    hosts: readonly string[],
    callId?: string,
  ): void {
    const toolId = this.toolIdFor(callId);
    if (!toolId) {
      this.deps.error(`Blocked ${name}: ${reason}`);
      return;
    }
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
          ...(this.turnId() ? { turnId: this.turnId() } : {}),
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
  private reconcileToolResults(result: ToolResult, toolId: string | undefined): void {
    if (!toolId) return;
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
            stdout: capHostOutput(hostResult.stdout || item.stdout),
            stderr: capHostOutput(hostResult.stderr || item.stderr),
            ...(hostResult.skippedReason ? { skippedReason: hostResult.skippedReason } : {}),
            ...(hostResult.error ? { error: hostResult.error } : {}),
            ...(hostResult.diff ? { diff: hostResult.diff } : {}),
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
          stdout: capHostOutput(hostResult.stdout),
          stderr: capHostOutput(hostResult.stderr),
          status: hostResult.status,
          exitCode: hostResult.exitCode,
          durationMs: hostResult.durationMs,
          collapsed: false,
          toolId,
          ...(hostResult.skippedReason ? { skippedReason: hostResult.skippedReason } : {}),
          ...(hostResult.error ? { error: hostResult.error } : {}),
          ...(hostResult.diff ? { diff: hostResult.diff } : {}),
          ...(this.turnId() ? { turnId: this.turnId() } : {}),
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
        ...(this.turnId() ? { turnId: this.turnId() } : {}),
      });
    }
    this.deps.update({ transcript });
  }
}
