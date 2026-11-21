import type { ApprovalRequest } from '../core/types.js';

export type CommandTone = 'info' | 'warn' | 'error' | 'success';

/** Structured body of a slash-command result. */
export type CommandOutputSection =
  | { kind: 'text'; text: string }
  | { kind: 'markdown'; text: string }
  | { kind: 'notice'; text: string; tone?: CommandTone }
  | {
      kind: 'report';
      title: string;
      text: string;
      tone?: CommandTone;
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
      /** Approval mode active when the prompt was sent. */
      mode?: 'plan' | 'build';
      /** Waiting behind the running task; rendered neutrally until it starts. */
      queued?: boolean;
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
      tool?: string;
      hosts?: string[];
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
      collapsed: boolean;
      /** Tool call this result belongs to, used to group results into one block. */
      toolId?: string;
      skippedReason?: string;
      error?: string;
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

export interface HostFormValues {
  name: string;
  address: string;
  port: string;
  user: string;
  auth: string;
  keyPath: string;
  tags: string;
  group: string;
  proxyJump: string;
}

export const HOST_AUTH_OPTIONS = [
  'agent',
  'key',
  'password',
  'keyboard-interactive',
] as const;

export type HostAuthOption = (typeof HOST_AUTH_OPTIONS)[number];

const HOST_FORM_KEYS: Array<keyof HostFormValues> = [
  'name',
  'address',
  'port',
  'user',
  'auth',
  'keyPath',
  'tags',
  'group',
  'proxyJump',
];

/** Fields shown for the selected auth method. `key path` only applies to key auth. */
export function hostFormFields(auth: string): Array<keyof HostFormValues> {
  return HOST_FORM_KEYS.filter((key) => key !== 'keyPath' || auth === 'key');
}

/** A modal interaction that is waiting for the operator. */
export type Interaction =
  | {
      type: 'approval';
      request: ApprovalRequest;
      mode: 'decide' | 'edit-plan' | 'answer';
      draft: string;
      /** First visible wrapped line in the scrollable detail view. */
      detailScroll: number;
      /** Selected answer option. The final index is the custom-answer entry. */
      answerIndex: number;
      /** True when the operator is typing a custom answer instead of choosing an option. */
      answerCustom: boolean;
      answer: string;
    }
  | {
      type: 'confirm';
      title: string;
      detail: string;
      action: 'delete-host';
      host: string;
      /** Rendered inside the persistent /hosts workspace. */
      hosts?: boolean;
    }
  | {
      type: 'confirm';
      title: string;
      detail: string;
      action: 'delete-group';
      group: string;
      /** Rendered inside the persistent /hosts workspace. */
      hosts?: boolean;
    }
  | { type: 'secret'; title: string; label: string; host: string; value: string; footer?: string }
  | {
      type: 'group-form';
      mode: 'create' | 'rename';
      title: string;
      label: string;
      value: string;
      originalName?: string;
      /** Rendered inside the persistent /hosts workspace. */
      hosts?: boolean;
    }
  | {
      type: 'host-form';
      mode: 'add' | 'edit';
      originalName?: string;
      values: HostFormValues;
      fieldIndex: number;
      /** Private keys found under ~/.ssh, offered as key-path choices. */
      keyOptions?: string[];
      /** Rendered inside the persistent /hosts workspace. */
      hosts?: boolean;
    };

/** True when an interaction belongs inside the persistent /hosts workspace. */
export function isHostsInteraction(interaction: Interaction | undefined): boolean {
  return Boolean(interaction && 'hosts' in interaction && interaction.hosts);
}

export interface PendingInteraction {
  public: Interaction;
  resolve: (result: InteractionResult) => void;
}

export interface InteractionResult {
  approved?: boolean;
  editedText?: string;
  answer?: string;
  secret?: string;
  form?: HostFormValues;
  text?: string;
  originalName?: string;
}
