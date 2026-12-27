import type { PromptMention } from '../../core/types.js';
import type { Tone } from '../../util/tone.js';

/** Structured body of a slash-command result. */
export type CommandOutputSection =
  | { kind: 'text'; text: string }
  | { kind: 'markdown'; text: string }
  | { kind: 'notice'; text: string; tone?: Tone }
  | {
      kind: 'report';
      title: string;
      text: string;
      tone?: Tone;
      footer?: string;
      /** Tables and aligned columns must stay plain text. */
      format?: 'text' | 'markdown';
    }
  | { kind: 'plan'; text: string; status: string };

/**
 * One rendered entry in the transcript. Items produced during one agent turn
 * carry the same `turnId`; the collapsible execution state lives in UIState so
 * it survives token streams and re-renders.
 */
export type TranscriptItem =
  | {
      id: string;
      kind: 'user';
      text: string;
      at: number;
      turnId?: string;
      /** Workspace files and folders mentioned in the prompt. */
      mentions?: PromptMention[];
      /** Approval mode active when the prompt was sent. */
      mode?: 'plan' | 'build';
      /** Waiting behind the running task; rendered neutrally until it starts. */
      queued?: boolean;
      /** Session-tree turn id, available once the task starts. */
      sessionTurnId?: string;
    }
  | {
      id: string;
      kind: 'assistant';
      text: string;
      at: number;
      streaming?: boolean;
      taskId?: string;
      turnId?: string;
    }
  | {
      id: string;
      kind: 'thinking';
      text: string;
      at: number;
      streaming?: boolean;
      taskId?: string;
      turnId?: string;
      /** Time spent streaming this reasoning block, when known. */
      durationMs?: number;
    }
  | {
      id: string;
      kind: 'notice';
      text: string;
      at: number;
      tone?: 'info' | 'warn' | 'error' | 'success';
      turnId?: string;
    }
  | {
      id: string;
      kind: 'command';
      command: string;
      text: string;
      at: number;
      tone?: 'info' | 'warn' | 'error' | 'success';
      footer?: string;
      format?: 'text' | 'markdown';
      /** Structured result body; text/footer remain for older transcripts. */
      sections?: CommandOutputSection[];
    }
  | {
      id: string;
      kind: 'tool';
      text: string;
      at: number;
      risk?: string;
      /** Structured display detail, e.g. the command or path without risk prefix. */
      detail?: string;
      tool?: string;
      hosts?: string[];
      /** Canonical lifecycle state; older transcripts may omit it. */
      state?: 'running' | 'ok' | 'failed';
      /** Result status when a tool has no per-host output. */
      ok?: boolean;
      byUser?: boolean;
      userCommand?: string;
      /** Approval mode when a `/run` prompt was sent. */
      userMode?: 'plan' | 'build';
      turnId?: string;
    }
  | { id: string; kind: 'plan'; text: string; at: number; status: string; turnId?: string }
  | {
      id: string;
      kind: 'host-output';
      at: number;
      host: string;
      command: string;
      stdout: string;
      stderr: string;
      status: 'running' | 'ok' | 'failed' | 'timeout' | 'skipped' | 'blocked';
      exitCode: number | null;
      durationMs: number;
      /** Bytes copied so far by a running transfer. */
      progress?: { done: number; total: number };
      collapsed: boolean;
      /** Tool call this result belongs to, used to group results into one block. */
      toolId?: string;
      skippedReason?: string;
      error?: string;
      /** Unified diff for an approved write/edit. */
      diff?: string;
      turnId?: string;
    }
  | { id: string; kind: 'summary'; text: string; at: number; status: string; turnId?: string }
  | {
      id: string;
      kind: 'report';
      title: string;
      text: string;
      at: number;
      tone?: 'info' | 'warn' | 'error' | 'success';
      footer?: string;
    }
  | { id: string; kind: 'audit'; text: string; at: number };

export interface AgentTurnRetryState {
  attempt: number;
  maxAttempts: number;
  retryAt: number;
  message: string;
}

/** Live, per-turn state for the collapsible reasoning and tool trace. */
export interface AgentTurnState {
  id: string;
  /** True when the execution block (thinking + tool trace) is expanded. */
  expanded: boolean;
  startedAt: number;
  finishedAt?: number;
  /** Total time spent waiting for the operator, excluded from the duration. */
  waitedMs?: number;
  /** Set while an approval, question, or secret prompt is open. */
  waitingSince?: number;
  retry?: AgentTurnRetryState;
}
