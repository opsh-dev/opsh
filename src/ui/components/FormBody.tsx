import React from 'react';
import {
  GLYPHS,
  HINTS,
  KEY_LABELS,
  SPACING,
  type KeyHint,
} from '../design.js';
import { countLabel } from '../format.js';
import type { OverlayTone } from '../theme.js';
import {
  HOST_AUTH_OPTIONS,
  HOST_PLATFORM_OPTIONS,
  HOST_SHELL_OPTIONS,
  hostFormFields,
  type HostAuthOption,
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
];

const FORM_LABEL_WIDTH = Math.max(...FORM_FIELDS.map((field) => field.label.length));

/** Help for the focused host-form field, only where the label is not enough. */
const FIELD_HELP: Partial<Record<keyof HostFormValues, string>> = {
  name: 'unique name used by /target and the sidebar',
  address: 'hostname or IP address',
  port: 'SSH port, 1-65535',
  keyPath: `${KEY_LABELS.upDown} pick a discovered key or type a path`,
  platform: `${KEY_LABELS.leftRight} remote OS; defaults to Linux`,
  shell: `${KEY_LABELS.leftRight} command language; defaults from the platform`,
  allowCommands: 'comma-separated literal prefixes treated as read-only (vendor profiles)',
  tags: 'comma-separated',
  proxyJump: 'host, user@host, or user@host:port',
};

/** What the selected SSH auth method does, shown while `auth` is focused. */
const AUTH_HELP: Record<HostAuthOption, string> = {
  agent: 'uses keys loaded in ssh-agent',
  key: 'reads a private key file',
  password: 'asks when connecting; never stored',
  'keyboard-interactive': 'asks for OTP/MFA when connecting; never stored',
};

export function formTitle(interaction: FormInteraction): string {
  if (interaction.type !== 'host-form') return interaction.title;
  return interaction.mode === 'add' ? 'Add host' : `Edit ${interaction.originalName ?? 'host'}`;
}

export function formTone(interaction: FormInteraction): OverlayTone {
  if (interaction.type === 'confirm') {
    return interaction.action === 'upgrade' ? 'accent' : 'danger';
  }
  return interaction.type === 'secret' ? 'warning' : 'accent';
}

export function formHints(interaction: FormInteraction): KeyHint[] {
  switch (interaction.type) {
    case 'confirm':
      return interaction.action === 'upgrade'
        ? [HINTS.install, HINTS.decline]
        : [HINTS.confirm, HINTS.decline];
    case 'secret':
      return [HINTS.submit, HINTS.cancel];
    case 'text-prompt':
      return [HINTS.submit, HINTS.cancel];
    case 'group-form':
      return [HINTS.save, HINTS.cancel];
    case 'host-form':
      return [HINTS.save, HINTS.nextField, HINTS.cancel];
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
}): React.ReactNode {
  const theme = useTheme();
  const { interaction } = props;
  const visible = new Set(hostFormFields(interaction.values.auth, interaction.values.platform));
  const fields = FORM_FIELDS.filter((field) => visible.has(field.key));
  const activeKey = fields[interaction.fieldIndex]?.key;
  const keyOptions = interaction.keyOptions ?? [];
  const help =
    activeKey === 'auth'
      ? AUTH_HELP[interaction.values.auth as HostAuthOption]
      : activeKey === 'keyPath' && keyOptions.length === 0
        ? 'no keys found in ~/.ssh; type a path'
        : activeKey && FIELD_HELP[activeKey];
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
      {fields.map((field) => {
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
              />
            ) : null}
          </box>
        );
      })}
      <text fg={theme.text.faint} wrapMode="none" truncate>
        {help ?? ' '}
      </text>
    </>
  );
}

/** Fields and text of a form, without the frame around them. */
export function FormBody(props: {
  interaction: FormInteraction;
  width: number;
  onHostValueChange?: (value: string) => void;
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
        />
      );
  }
}
