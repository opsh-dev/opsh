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
