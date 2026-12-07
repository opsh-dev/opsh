import type { ApprovalRequest } from '../../core/types.js';
import type { HostFormValues } from '../hosts/hostForm.js';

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
      /** Typed confirmation for destructive actions; compared before approving. */
      confirmation: string;
      /** Session that asked for this decision, attached when the dialog is shown. */
      sessionId?: string;
      sessionTitle?: string;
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
  | {
      type: 'confirm';
      title: string;
      detail: string;
      action: 'delete-session';
      sessionId: string;
      sessionTitle: string;
    }
  | { type: 'secret'; title: string; label: string; host: string; value: string; footer?: string }
  | {
      type: 'text-prompt';
      title: string;
      label: string;
      value: string;
      /** Session that asked for this input, attached when the dialog is shown. */
      sessionId?: string;
    }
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

/**
 * The interaction the operator can currently see. A session-bound approval or
 * question stays pending in the background and appears only when that session
 * is active; global confirmations and prompts remain visible everywhere.
 */
export function interactionForSession(
  interaction: Interaction | undefined,
  sessionId: string | undefined,
): Interaction | undefined {
  if (!interaction) return undefined;
  if (interaction.type !== 'approval' && interaction.type !== 'text-prompt') return interaction;
  if (!interaction.sessionId) return interaction;
  return interaction.sessionId === sessionId ? interaction : undefined;
}

export interface PendingInteraction {
  public: Interaction;
  resolve: (result: InteractionResult) => void;
  /** Tab whose task is waiting for this interaction. */
  sessionId?: string;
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
