import React from 'react';
import { textAttributes } from './style.js';
import {
  HOST_AUTH_OPTIONS,
  hostFormFields,
  type HostAuthOption,
  type HostFormValues,
  type Interaction,
} from '../types.js';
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
}): React.ReactNode {
  return (
    <box
      width={props.width}
      height={props.height}
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
    >
      <box
        flexDirection="column"
        width={approvalDialogWidth(props.width)}
        borderStyle="single"
        borderColor={props.color}
        paddingX={1}
      >
        {props.children}
      </box>
    </box>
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
}): React.ReactNode {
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
        <text attributes={textAttributes({ bold: true })} fg={titleColor}>
          {request.title}
        </text>
        {multiHost ? (
          <text fg={theme.warning}>This task targets more than the configured confirmation threshold.</text>
        ) : null}
        {editing ? (
          <text fg={theme.faint}>
            Editing plan. Enter adds a line. ↑/↓ lines · ←/→ cursor · Home/End line.
          </text>
        ) : null}
        <box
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
              <text key={`${editing ? 'plan' : 'detail'}-${detailView.startLine + index}-${index}`}>
                <span>{line.before}</span>
                {caret ? (
                  <Caret key={`plan-${interaction.draftCursor}-${index}`} char={caret.caret} />
                ) : null}
                <span>{caret ? caret.rest : line.after}</span>
              </text>
            );
          })}
        </box>
        {answerSelecting && choiceView ? (
          <box flexDirection="column" height={answerRows}>
            {choiceView.items.map((choice) => {
              const selected = choice.index === interaction.answerIndex;
              const custom = choice.index === options.length;
              return (
                <text
                  key={`answer-${choice.index}`}
                  fg={selected ? theme.accent : custom ? theme.muted : undefined}
                >
                  {selected ? '› ' : '  '}
                  {choice.label}
                </text>
              );
            })}
          </box>
        ) : answer ? (
          <text>
            <span fg={theme.accent}>answer › </span>
            <span>{interaction.answer}</span>
            <Caret key={`answer-${interaction.answer.length}`} />
          </text>
        ) : null}
        <text fg={theme.faint}>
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
        </text>
      </Dialog>
    );
  }
  if (interaction.type === 'confirm') {
    return (
      <Dialog width={props.width} height={props.height} color={theme.error}>
        <text attributes={textAttributes({ bold: true })} fg={theme.error}>
          {interaction.title}
        </text>
        <text>{clip(interaction.detail, 12)}</text>
        <text fg={theme.faint}>y confirm · n/Esc cancel</text>
      </Dialog>
    );
  }
  if (interaction.type === 'secret') {
    return (
      <Dialog width={props.width} height={props.height} color={theme.warning}>
        <text attributes={textAttributes({ bold: true })} fg={theme.warning}>
          {interaction.title}
        </text>
        <text>{interaction.label}</text>
        <text>
          <span fg={theme.accent}>secret › </span>
          <span>{'•'.repeat(Math.min(48, interaction.value.length))}</span>
          <Caret key={`secret-${interaction.value.length}`} />
        </text>
        <text fg={theme.faint}>Input is hidden and kept in memory only. Enter submit · Esc cancel.</text>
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
      <text attributes={textAttributes({ bold: true })} fg={theme.accent}>
        {interaction.mode === 'add' ? 'Add host' : `Edit host ${interaction.originalName ?? ''}`}
      </text>
      {fields.map((field, index) => {
        const value = interaction.values[field.key];
        const active = index === interaction.fieldIndex;
        if (field.key === 'auth') {
          return (
            <box key={field.key} flexDirection="column">
              <text>
                <span fg={active ? theme.accent : theme.muted}>
                  {active ? '› ' : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </span>
                <span attributes={textAttributes({ bold: active })} fg={active ? theme.text : undefined}>
                  {active ? `‹ ${value} ›` : value}
                </span>
              </text>
              {active ? (
                <text>
                  {'  '}
                  {HOST_AUTH_OPTIONS.map((option, optionIndex) => (
                    <React.Fragment key={option}>
                      {optionIndex > 0 ? <span fg={theme.faint}> · </span> : null}
                      {option === value ? (
                        <span attributes={textAttributes({ bold: true })} fg={theme.accent}>
                          [{option}]
                        </span>
                      ) : (
                        <span fg={theme.muted}>{option}</span>
                      )}
                    </React.Fragment>
                  ))}
                </text>
              ) : null}
            </box>
          );
        }
        if (field.key === 'keyPath') {
          const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
          const caret = view ? splitCaret(view.after) : undefined;
          const selectedIndex = Math.max(0, keyOptions.indexOf(value));
          const keyView = suggestionWindow(keyOptions, selectedIndex, 2);
          return (
            <box key={field.key} flexDirection="column">
              <text>
                <span fg={active ? theme.accent : theme.muted}>
                  {active ? '› ' : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </span>
                <span>{view ? view.before : value}</span>
                {caret ? (
                  <Caret key={`${field.key}-${interaction.cursor}`} char={caret.caret} />
                ) : null}
                {view ? <span>{caret ? caret.rest : view.after}</span> : null}
              </text>

              {active && keyOptions.length > 0 ? (
                <text>
                  {'  '}
                  {keyView.start > 0 ? <span fg={theme.faint}>… · </span> : null}
                  {keyView.items.map((keyPath, offset) => {
                    const selected = keyPath === value;
                    return (
                      <React.Fragment key={keyPath}>
                        {offset > 0 ? <span fg={theme.faint}> · </span> : null}
                        {selected ? (
                          <span attributes={textAttributes({ bold: true })} fg={theme.accent}>
                            [{keyPath}]
                          </span>
                        ) : (
                          <span fg={theme.muted}>{keyPath}</span>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {keyOptions.length > keyView.start + keyView.items.length ? (
                    <span fg={theme.faint}> · …</span>
                  ) : null}
                </text>
              ) : null}
            </box>
          );
        }
        const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
        const caret = view ? splitCaret(view.after) : undefined;
        return (
          <text key={field.key}>
            <span fg={active ? theme.accent : theme.muted}>
              {active ? '› ' : '  '}
              {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
            </span>
            <span>{view ? view.before : value}</span>
            {caret ? (
              <Caret key={`${field.key}-${interaction.cursor}`} char={caret.caret} />
            ) : null}
            {view ? <span>{caret ? caret.rest : view.after}</span> : null}
          </text>
        );
      })}
      <text> </text>
      <text fg={theme.muted}>{activeField ? `${activeLabel}: ${fieldHelp}` : ''}</text>
      <text fg={theme.faint}>Enter save · Esc cancel</text>
      <text fg={theme.faint}>Passwords are never stored here.</text>
    </Dialog>
  );
}
