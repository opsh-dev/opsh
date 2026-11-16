import React from 'react';
import { Box, Text } from 'ink';
import {
  HOST_AUTH_OPTIONS,
  hostFormFields,
  type HostAuthOption,
  type HostFormValues,
  type Interaction,
} from '../AppController.js';
import { splitAtCursor, splitCaret } from '../input.js';
import {
  approvalDialogLayout,
  approvalDialogWidth,
  approvalWindow,
  approvalDetailText,
  answerChoiceLayout,
  answerChoiceMaxRows,
} from '../approvalView.js';
import { suggestionWindow } from '../slash.js';
import { countLabel } from '../format.js';
import { theme } from '../theme.js';
import { Caret } from './Caret.js';

function Dialog(props: {
  width: number;
  height: number;
  color: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Box
      width={props.width}
      height={props.height}
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
    >
      <Box
        flexDirection="column"
        width={approvalDialogWidth(props.width)}
        borderStyle="single"
        borderColor={props.color}
        paddingX={1}
      >
        {props.children}
      </Box>
    </Box>
  );
}

function clip(text: string, maxLines: number): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n… ${countLabel(lines.length - maxLines, 'more line')}`;
}

const FORM_FIELDS: Array<{ key: keyof HostFormValues; label: string }> = [
  { key: 'name', label: 'name' },
  { key: 'address', label: 'address' },
  { key: 'port', label: 'port' },
  { key: 'user', label: 'user' },
  { key: 'auth', label: 'auth' },
  { key: 'keyPath', label: 'key path' },
  { key: 'tags', label: 'tags' },
  { key: 'group', label: 'group' },
  { key: 'proxyJump', label: 'proxy jump' },
];

const FORM_LABEL_WIDTH = Math.max(...FORM_FIELDS.map((field) => field.label.length));

/** What the active host-form field expects, shown below the fields. */
const FIELD_HELP: Record<keyof HostFormValues, string> = {
  name: 'required · unique host name used by /target and the sidebar',
  address: 'required · hostname or IP address',
  port: 'SSH port · default 22 · 1-65535',
  user: 'required · SSH login user · defaults to your local username',
  auth: 'required · SSH authentication method',
  keyPath: 'required for key auth · ↑/↓ pick a discovered key or type a path',
  tags: 'optional · comma-separated tags for /target tag:<name>',
  group: 'optional · sidebar group heading',
  proxyJump: 'optional · jump host: host, user@host, or user@host:port',
};

/** What the selected SSH auth method does, shown while `auth` is focused. */
const AUTH_HELP: Record<HostAuthOption, string> = {
  agent: 'uses keys loaded in ssh-agent; no key path',
  key: 'reads a private key file; set key path below',
  password: 'prompts for the account password; never stored',
  'keyboard-interactive': 'prompts for OTP/MFA; never stored',
};

export function Modal(props: {
  interaction: Interaction;
  width: number;
  height: number;
}): React.ReactElement {
  const { interaction } = props;
  if (interaction.type === 'approval') {
    const request = interaction.request;
    const titleColor =
      request.kind === 'plan'
        ? theme.accent
        : request.risk === 'destructive'
          ? theme.error
          : theme.warning;
    const editing = interaction.mode === 'edit-plan';
    const multiHost = request.kind === 'multi-host';
    const answer = interaction.mode === 'answer';
    const options = request.options ?? [];
    const answerSelecting = answer && !interaction.answerCustom && options.length > 0;
    const width = approvalDialogWidth(props.width);
    const choiceLayout = answer
      ? answerChoiceLayout(
          options,
          interaction.answerCustom,
          interaction.answerIndex,
          Math.max(10, width - 4),
          answerChoiceMaxRows(props.height, { multiHost }),
        )
      : undefined;
    const answerRows = choiceLayout?.rows ?? 0;
    const detailText = editing ? interaction.draft : approvalDetailText(request);
    const layout = approvalDialogLayout(props.width, props.height, detailText, {
      editing,
      multiHost,
      answerRows,
    });
    const viewport = layout.viewport;
    const detailView = approvalWindow(
      detailText,
      viewport,
      editing ? { cursor: interaction.draftCursor } : { top: interaction.detailScroll },
    );
    const scrollable = layout.maxScroll > 0;
    const position = scrollable
      ? ` · lines ${detailView.startLine + 1}-${detailView.endLine}/${detailView.totalLines}`
      : '';
    const choiceView = answerSelecting ? choiceLayout : undefined;
    const choiceCounter =
      choiceView && choiceView.total > choiceView.items.length
        ? ` · ${interaction.answerIndex + 1}/${choiceView.total}`
        : '';
    return (
      <Dialog width={props.width} height={props.height} color={titleColor}>
        <Text bold color={titleColor}>
          {request.title}
        </Text>
        {multiHost ? (
          <Text color={theme.warning}>This task targets more than the configured confirmation threshold.</Text>
        ) : null}
        {editing ? (
          <Text color={theme.faint}>
            Editing plan. Enter adds a line. ↑/↓ lines · ←/→ cursor · Home/End line.
          </Text>
        ) : null}
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={theme.border}
          paddingX={1}
          height={viewport.rows + 2}
          overflow="hidden"
        >
          {detailView.lines.map((line, index) => {
            const caret = line.cursor ? splitCaret(line.after) : undefined;
            return (
              <Text key={`${editing ? 'plan' : 'detail'}-${detailView.startLine + index}-${index}`}>
                <Text>{line.before}</Text>
                {caret ? (
                  <Caret key={`plan-${interaction.draftCursor}-${index}`} char={caret.caret} />
                ) : null}
                <Text>{caret ? caret.rest : line.after}</Text>
              </Text>
            );
          })}
        </Box>
        {answerSelecting && choiceView ? (
          <Box flexDirection="column" height={answerRows}>
            {choiceView.items.map((choice) => {
              const selected = choice.index === interaction.answerIndex;
              const custom = choice.index === options.length;
              return (
                <Text
                  key={`answer-${choice.index}`}
                  color={selected ? theme.accent : custom ? theme.muted : undefined}
                  wrap="wrap"
                >
                  {selected ? '› ' : '  '}
                  {choice.label}
                </Text>
              );
            })}
          </Box>
        ) : answer ? (
          <Text>
            <Text color={theme.accent}>answer › </Text>
            <Text>{interaction.answer}</Text>
            <Caret key={`answer-${interaction.answer.length}`} />
          </Text>
        ) : null}
        <Text color={theme.faint}>
          {editing
            ? `Ctrl+S approve · Esc back${position}`
            : answerSelecting
              ? `↑/↓ select · Enter choose · Esc deny${scrollable ? ` · PgUp/PgDn scroll${position}` : ''}${choiceCounter}`
              : answer
                ? `Enter submit · Esc ${options.length > 0 ? 'back' : 'deny'}${scrollable ? ` · ↑/↓ scroll${position}` : ''}`
                : request.kind === 'plan'
                  ? `y approve · e edit · n deny · Esc deny${scrollable ? ` · ↑/↓ scroll${position}` : ''}`
                  : request.kind === 'question'
                    ? `Enter submit · Esc deny${scrollable ? ` · ↑/↓ scroll${position}` : ''}`
                    : `y approve · n deny · Esc deny${scrollable ? ` · ↑/↓ scroll${position}` : ''}`}
        </Text>
      </Dialog>
    );
  }
  if (interaction.type === 'confirm') {
    return (
      <Dialog width={props.width} height={props.height} color={theme.error}>
        <Text bold color={theme.error}>
          {interaction.title}
        </Text>
        <Text>{clip(interaction.detail, 12)}</Text>
        <Text color={theme.faint}>y confirm · n/Esc cancel</Text>
      </Dialog>
    );
  }
  if (interaction.type === 'secret') {
    return (
      <Dialog width={props.width} height={props.height} color={theme.warning}>
        <Text bold color={theme.warning}>
          {interaction.title}
        </Text>
        <Text>{interaction.label}</Text>
        <Text>
          <Text color={theme.accent}>secret › </Text>
          <Text>{'•'.repeat(Math.min(48, interaction.value.length))}</Text>
          <Caret key={`secret-${interaction.value.length}`} />
        </Text>
        <Text color={theme.faint}>Input is hidden and kept in memory only. Enter submit · Esc cancel.</Text>
      </Dialog>
    );
  }
  const visibleFields = new Set(hostFormFields(interaction.values.auth));
  const fields = FORM_FIELDS.filter((field) => visibleFields.has(field.key));
  const activeField = fields[interaction.fieldIndex]?.key;
  const activeLabel = activeField
    ? FORM_FIELDS.find((field) => field.key === activeField)?.label ?? activeField
    : '';
  const keyOptions = interaction.keyOptions ?? [];
  const authHelp = AUTH_HELP[interaction.values.auth as HostAuthOption];
  const fieldHelp =
    activeField === 'auth'
      ? `${interaction.values.auth} · ${authHelp} · ←/→ to change`
      : activeField === 'keyPath' && keyOptions.length === 0
        ? 'required for key auth · type a private key path; no keys found in ~/.ssh'
        : activeField
          ? FIELD_HELP[activeField]
          : '';
  return (
    <Dialog width={props.width} height={props.height} color={theme.accent}>
      <Text bold color={theme.accent}>
        {interaction.mode === 'add' ? 'Add host' : `Edit host ${interaction.originalName ?? ''}`}
      </Text>
      {fields.map((field, index) => {
        const value = interaction.values[field.key];
        const active = index === interaction.fieldIndex;
        if (field.key === 'auth') {
          return (
            <Box key={field.key} flexDirection="column">
              <Text>
                <Text color={active ? theme.accent : theme.muted}>
                  {active ? '› ' : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </Text>
                <Text bold={active} color={active ? theme.text : undefined}>
                  {active ? `‹ ${value} ›` : value}
                </Text>
              </Text>
              {active ? (
                <Text>
                  {'  '}
                  {HOST_AUTH_OPTIONS.map((option, optionIndex) => (
                    <React.Fragment key={option}>
                      {optionIndex > 0 ? <Text color={theme.faint}> · </Text> : null}
                      {option === value ? (
                        <Text bold color={theme.accent}>
                          [{option}]
                        </Text>
                      ) : (
                        <Text color={theme.muted}>{option}</Text>
                      )}
                    </React.Fragment>
                  ))}
                </Text>
              ) : null}
            </Box>
          );
        }
        if (field.key === 'keyPath') {
          const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
          const caret = view ? splitCaret(view.after) : undefined;
          const selectedIndex = Math.max(0, keyOptions.indexOf(value));
          const keyView = suggestionWindow(keyOptions, selectedIndex, 2);
          return (
            <Box key={field.key} flexDirection="column">
              <Text>
                <Text color={active ? theme.accent : theme.muted}>
                  {active ? '› ' : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </Text>
                <Text>{view ? view.before : value}</Text>
                {caret ? (
                  <Caret key={`${field.key}-${interaction.cursor}`} char={caret.caret} />
                ) : null}
                {view ? <Text>{caret ? caret.rest : view.after}</Text> : null}
              </Text>

              {active && keyOptions.length > 0 ? (
                <Text>
                  {'  '}
                  {keyView.start > 0 ? <Text color={theme.faint}>… · </Text> : null}
                  {keyView.items.map((keyPath, offset) => {
                    const selected = keyPath === value;
                    return (
                      <React.Fragment key={keyPath}>
                        {offset > 0 ? <Text color={theme.faint}> · </Text> : null}
                        {selected ? (
                          <Text bold color={theme.accent}>
                            [{keyPath}]
                          </Text>
                        ) : (
                          <Text color={theme.muted}>{keyPath}</Text>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {keyOptions.length > keyView.start + keyView.items.length ? (
                    <Text color={theme.faint}> · …</Text>
                  ) : null}
                </Text>
              ) : null}
            </Box>
          );
        }
        const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
        const caret = view ? splitCaret(view.after) : undefined;
        return (
          <Text key={field.key}>
            <Text color={active ? theme.accent : theme.muted}>
              {active ? '› ' : '  '}
              {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
            </Text>
            <Text>{view ? view.before : value}</Text>
            {caret ? (
              <Caret key={`${field.key}-${interaction.cursor}`} char={caret.caret} />
            ) : null}
            {view ? <Text>{caret ? caret.rest : view.after}</Text> : null}
          </Text>
        );
      })}
      <Text> </Text>
      <Text color={theme.muted}>{activeField ? `${activeLabel}: ${fieldHelp}` : ''}</Text>
      <Text color={theme.faint}>Enter save · Esc cancel</Text>
      <Text color={theme.faint}>Passwords are never stored here.</Text>
    </Dialog>
  );
}
