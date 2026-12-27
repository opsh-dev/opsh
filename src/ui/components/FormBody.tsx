import React from 'react';
import { GLYPHS, SPACING } from '../design.js';
import type { DialogActionGroups } from '../dialogActions.js';
import { countLabel } from '../format.js';
import {
  HOST_AUTH_OPTIONS,
  HOST_PLATFORM_OPTIONS,
  HOST_SHELL_OPTIONS,
  hostFormFields,
  type HostFormValues,
} from '../hosts/hostForm.js';
import type { Interaction } from '../interaction/types.js';
import { FormField, InlineChoices, formLabelColumns } from './FormField.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/** Confirmations, secrets, and forms: everything except agent approvals. */
export type FormInteraction = Exclude<Interaction, { type: 'approval' }>;
type HostForm = Extract<Interaction, { type: 'host-form' }>;

const FORM_FIELDS: Array<{ key: keyof HostFormValues; label: string }> = [
  { key: 'name', label: 'Name' },
  { key: 'address', label: 'Address' },
  { key: 'port', label: 'Port' },
  { key: 'user', label: 'User' },
  { key: 'auth', label: 'Auth' },
  { key: 'keyPath', label: 'Key path' },
  { key: 'platform', label: 'Platform' },
  { key: 'shell', label: 'Shell' },
  { key: 'allowCommands', label: 'Allow commands' },
  { key: 'tags', label: 'Tags' },
  { key: 'group', label: 'Group' },
  { key: 'proxyJump', label: 'Proxy jump' },
  { key: 'proxyCommand', label: 'Proxy command' },
  { key: 'hostKeyAlias', label: 'Host key alias' },
];

const FORM_LABEL_WIDTH = Math.max(...FORM_FIELDS.map((field) => field.label.length));

export function formTitle(interaction: FormInteraction): string {
  if (interaction.type !== 'host-form') return interaction.title;
  return interaction.mode === 'add' ? 'Add host' : `Edit ${interaction.originalName ?? 'host'}`;
}

export interface FormActionCallbacks {
  onCancel?: () => void;
  onSubmit?: () => void;
  onConfirm?: (approved: boolean) => void;
}

export function formActions(
  interaction: FormInteraction,
  callbacks: FormActionCallbacks = {},
): DialogActionGroups {
  const cancel = { label: 'cancel', key: 'Esc', onTrigger: callbacks.onCancel };
  switch (interaction.type) {
    case 'confirm':
      return {
        secondary: [
          {
            label: 'cancel',
            key: 'n',
            onTrigger: () => callbacks.onConfirm?.(false),
          },
        ],
        primary: [
          {
            label: interaction.action.startsWith('delete-') ? 'delete' : 'confirm',
            key: 'y',
            tone: 'danger',
            onTrigger: () => callbacks.onConfirm?.(true),
          },
        ],
      };
    case 'secret':
    case 'text-prompt':
      return {
        secondary: [cancel],
        primary: [{ label: 'submit', key: 'Enter', onTrigger: callbacks.onSubmit }],
      };
    case 'group-form':
    case 'host-form':
      return {
        secondary: [cancel],
        primary: [{ label: 'save', key: 'Enter', onTrigger: callbacks.onSubmit }],
      };
  }
}

function clip(text: string, maxLines: number): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n${GLYPHS.ellipsis} ${countLabel(lines.length - maxLines, 'more line')}`;
}

function HostFormBody(props: {
  interaction: HostForm;
  width: number;
  onValueChange?: (value: string) => void;
  onChooseChoice?: (value: string) => void;
  onFocusField?: (index: number) => void;
}): React.ReactNode {
  const theme = useTheme();
  const { interaction } = props;
  const visible = new Set(hostFormFields(interaction.values.auth, interaction.values.platform));
  const fields = FORM_FIELDS.filter((field) => visible.has(field.key));
  const activeKey = fields[interaction.fieldIndex]?.key;
  const keyOptions = interaction.keyOptions ?? [];
  const choices =
    activeKey === 'auth'
      ? { options: HOST_AUTH_OPTIONS, visible: 3 }
      : activeKey === 'platform'
        ? { options: HOST_PLATFORM_OPTIONS, visible: 4 }
        : activeKey === 'shell'
          ? { options: HOST_SHELL_OPTIONS, visible: 3 }
          : activeKey === 'keyPath' && keyOptions.length > 0
            ? { options: keyOptions, visible: 2 }
            : undefined;
  return (
    <>
      {fields.map((field, index) => {
        const value = interaction.values[field.key];
        const active = field.key === activeKey;
        return (
          <box key={field.key} flexDirection="column">
            <FormField
              label={field.label}
              labelWidth={FORM_LABEL_WIDTH}
              width={props.width}
              focused={active}
              value={value}
              onFocus={() => props.onFocusField?.(index)}
              onInput={props.onValueChange}
            >
              {field.key === 'auth' || field.key === 'platform' || field.key === 'shell' ? (
                <text
                  attributes={textAttributes({ bold: active })}
                  fg={active ? theme.text.base : theme.text.muted}
                  wrapMode="none"
                  truncate
                >
                  {active ? `${GLYPHS.chevronLeft} ${value} ${GLYPHS.chevronRight}` : value}
                </text>
              ) : null}
            </FormField>
            {active && choices ? (
              <InlineChoices
                options={choices.options}
                value={value}
                visible={choices.visible}
                indent={formLabelColumns(FORM_LABEL_WIDTH) + SPACING.xs}
                onChoose={props.onChooseChoice ?? props.onValueChange}
              />
            ) : null}
          </box>
        );
      })}
    </>
  );
}

/** Fields and text of a form, without the frame around them. */
export function FormBody(props: {
  interaction: FormInteraction;
  width: number;
  onHostValueChange?: (value: string) => void;
  onHostChooseChoice?: (value: string) => void;
  onHostFocusField?: (index: number) => void;
  onGroupValueChange?: (value: string) => void;
  onSubmitGroup?: () => void;
  onTextValueChange?: (value: string) => void;
  onSubmitText?: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const { interaction } = props;
  switch (interaction.type) {
    case 'confirm':
      return <text fg={theme.text.base}>{clip(interaction.detail, 12)}</text>;
    case 'secret':
      return (
        <>
          <text fg={theme.text.base}>{interaction.label}</text>
          <FormField label="Secret" width={props.width} focused masked value={interaction.value} />
          <text fg={theme.text.faint}>
            {interaction.footer ?? 'Input is hidden and kept in memory only.'}
          </text>
        </>
      );
    case 'text-prompt':
      return (
        <FormField
          label={interaction.label}
          width={props.width}
          focused
          value={interaction.value}
          onInput={props.onTextValueChange}
          onSubmit={props.onSubmitText}
        />
      );
    case 'group-form':
      return (
        <FormField
          label={interaction.label}
          width={props.width}
          focused
          value={interaction.value}
          onInput={props.onGroupValueChange}
          onSubmit={props.onSubmitGroup}
        />
      );
    case 'host-form':
      return (
        <HostFormBody
          interaction={interaction}
          width={props.width}
          onValueChange={props.onHostValueChange}
          onChooseChoice={props.onHostChooseChoice}
          onFocusField={props.onHostFocusField}
        />
      );
  }
}
