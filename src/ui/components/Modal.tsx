import React from 'react';
import type { ScrollBoxRenderable, TextareaRenderable } from '@opentui/core';
import { textAttributes } from './style.js';
import {
  HOST_AUTH_OPTIONS,
  hostFormFields,
  type HostAuthOption,
  type HostFormValues,
  type Interaction,
} from '../types.js';
import {
  approvalDialogLayout,
  approvalDialogWidth,
  approvalDetailText,
  answerChoiceMaxRows,
  CUSTOM_ANSWER_LABEL,
} from '../approvalView.js';
import { suggestionWindow } from '../slash.js';
import { countLabel } from '../format.js';
import { Caret } from './Caret.js';
import { useTheme } from './ThemeProvider.js';

function Dialog(props: {
  width: number;
  height: number;
  color: string;
  frameless?: boolean;
  children: React.ReactNode;
}): React.ReactNode {
  const panel = (
    <box
      flexDirection="column"
      width={approvalDialogWidth(props.width)}
      borderStyle="single"
      borderColor={props.color}
      paddingX={1}
      flexShrink={0}
    >
      {props.children}
    </box>
  );
  if (props.frameless) return panel;
  return (
    <box
      width={props.width}
      height={props.height}
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
    >
      {panel}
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
  tags: 'optional · comma-separated tags shown in the /target picker',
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
  /** Render only the bordered panel, for embedding in the /hosts workspace. */
  frameless?: boolean;
  onDetailScroll?: (offset: number) => void;
  onDraftChange?: (text: string) => void;
  onAnswerIndexChange?: (index: number) => void;
  onChooseAnswer?: (index: number) => void;
  onAnswerChange?: (value: string) => void;
  onSubmitAnswer?: () => void;
  onSecretChange?: (value: string) => void;
  onSubmitSecret?: () => void;
  onHostValueChange?: (value: string) => void;
  onGroupValueChange?: (value: string) => void;
  onSubmitGroup?: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const { interaction } = props;
  const detailScroll = React.useRef<ScrollBoxRenderable>(null);
  const planEditor = React.useRef<TextareaRenderable>(null);

  React.useEffect(() => {
    if (interaction.type !== 'approval' || interaction.mode === 'edit-plan') return;
    detailScroll.current?.scrollTo(interaction.detailScroll);
  }, [interaction]);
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
    const answerRows = answer
      ? answerChoiceMaxRows(props.height, { multiHost, choices: options.length })
      : 0;
    const detailText = editing ? interaction.draft : approvalDetailText(request);
    const layout = approvalDialogLayout(props.width, props.height, detailText, {
      editing,
      multiHost,
      answerRows,
    });
    const viewport = layout.viewport;
    const scrollable = layout.maxScroll > 0;
    const position = scrollable
      ? ` · line ${Math.min(layout.totalLines, interaction.detailScroll + 1)}/${layout.totalLines}`
      : '';
    return (
      <Dialog frameless={props.frameless} width={props.width} height={props.height} color={titleColor}>
        <text wrapMode="word" attributes={textAttributes({ bold: true })} fg={titleColor}>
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
          {editing ? (
            <textarea
              ref={planEditor}
              key={`plan-${request.id}`}
              width="100%"
              height={viewport.rows}
              initialValue={interaction.draft}
              focused
              wrapMode="word"
              textColor={theme.text}
              focusedTextColor={theme.text}
              cursorColor={theme.accent}
              selectionBg={theme.accent}
              selectionFg={theme.background}
              onContentChange={() => {
                const editor = planEditor.current;
                if (editor) props.onDraftChange?.(editor.plainText);
              }}
            />
          ) : (
            <scrollbox
              ref={detailScroll}
              height={viewport.rows}
              scrollY
              verticalScrollbarOptions={{
                visible: false,
                onChange: (position: number) => props.onDetailScroll?.(Math.round(position)),
              }}
              horizontalScrollbarOptions={{ visible: false }}
            >
              {request.kind === 'write-file' && request.diff ? (
                <diff
                  diff={request.diff}
                  wrapMode="word"
                  width="100%"
                  fg={theme.text}
                  addedBg={theme.panel}
                  removedBg={theme.panel}
                  contextBg={theme.background}
                  addedContentBg={theme.panel}
                  removedContentBg={theme.panel}
                  contextContentBg={theme.background}
                  addedSignColor={theme.success}
                  removedSignColor={theme.error}
                  lineNumberFg={theme.faint}
                  lineNumberBg={theme.background}
                />
              ) : (
                <text wrapMode="word" width="100%" fg={theme.text}>{detailText}</text>
              )}
            </scrollbox>
          )}
        </box>
        {answerSelecting ? (
          <box flexDirection="column" height={answerRows}>
            <select
              options={[...options, CUSTOM_ANSWER_LABEL].map((label) => ({
                name: label,
                description: '',
              }))}
              selectedIndex={interaction.answerIndex}
              focused
              height={answerRows}
              showDescription={false}
              backgroundColor="transparent"
              textColor={theme.text}
              focusedTextColor={theme.text}
              selectedBackgroundColor={theme.accent}
              selectedTextColor={theme.background}
              onChange={(index) => props.onAnswerIndexChange?.(index)}
              onSelect={(index) => props.onChooseAnswer?.(index)}
            />
          </box>
        ) : answer ? (
          <box flexDirection="row">
            <text fg={theme.accent}>answer › </text>
            <input
              flexGrow={1}
              value={interaction.answer}
              focused
              backgroundColor="transparent"
              textColor={theme.text}
              focusedTextColor={theme.text}
              cursorColor={theme.accent}
              selectionBg={theme.accent}
              selectionFg={theme.background}
              onInput={(value) => props.onAnswerChange?.(value)}
              onSubmit={() => props.onSubmitAnswer?.()}
            />
          </box>
        ) : null}
        <text fg={theme.faint}>
          {editing
            ? `Ctrl+S approve · Esc back${position}`
            : answerSelecting
              ? `↑/↓ select · Enter choose · Esc deny${scrollable ? ` · PgUp/PgDn scroll${position}` : ''}`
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
      <Dialog frameless={props.frameless} width={props.width} height={props.height} color={theme.error}>
        <text attributes={textAttributes({ bold: true })} fg={theme.error}>
          {interaction.title}
        </text>
        <text fg={theme.text}>{clip(interaction.detail, 12)}</text>
        <text fg={theme.faint}>y confirm · n/Esc cancel</text>
      </Dialog>
    );
  }
  if (interaction.type === 'secret') {
    return (
      <Dialog frameless={props.frameless} width={props.width} height={props.height} color={theme.warning}>
        <text attributes={textAttributes({ bold: true })} fg={theme.warning}>
          {interaction.title}
        </text>
        <text fg={theme.text}>{interaction.label}</text>
        <text fg={theme.text}>
          <span fg={theme.accent}>secret › </span>
          <span>{'•'.repeat(Math.min(48, interaction.value.length))}</span>
          <Caret key={`secret-${interaction.value.length}`} />
        </text>
        <text fg={theme.faint}>
          {interaction.footer ?? 'Input is hidden and kept in memory only. Enter submit · Esc cancel.'}
        </text>
      </Dialog>
    );
  }
  if (interaction.type === 'group-form') {
    const inputWidth = Math.max(
      8,
      approvalDialogWidth(props.width) - interaction.label.length - 8,
    );
    return (
      <Dialog frameless={props.frameless} width={props.width} height={props.height} color={theme.accent}>
        <text attributes={textAttributes({ bold: true })} fg={theme.accent}>
          {interaction.title}
        </text>
        <box flexDirection="row">
          <text fg={theme.muted}>{interaction.label}: </text>
          <input
            width={inputWidth}
            value={interaction.value}
            focused
            backgroundColor="transparent"
            textColor={theme.text}
            focusedTextColor={theme.text}
            cursorColor={theme.accent}
            selectionBg={theme.accent}
            selectionFg={theme.background}
            onInput={(value) => props.onGroupValueChange?.(value)}
            onSubmit={() => props.onSubmitGroup?.()}
          />
        </box>
        <text fg={theme.faint}>Enter save · Esc cancel</text>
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
    <Dialog frameless={props.frameless} width={props.width} height={props.height} color={theme.accent}>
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
                <span attributes={textAttributes({ bold: active })} fg={theme.text}>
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
        const selectedIndex = Math.max(0, keyOptions.indexOf(value));
        const keyView = suggestionWindow(keyOptions, selectedIndex, 2);
        // Dialog content width is the border box minus borders (2) and
        // horizontal padding (2). The label occupies the two-cell marker,
        // the padded label, the colon, and one space.
        const inputWidth = Math.max(
          4,
          approvalDialogWidth(props.width) - FORM_LABEL_WIDTH - 8,
        );
        return (
          <box key={field.key} flexDirection="column">
            <box flexDirection="row">
              <text fg={active ? theme.accent : theme.muted}>
                {active ? '› ' : '  '}
                {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
              </text>
              <input
                width={inputWidth}
                value={value}
                focused={active}
                backgroundColor="transparent"
                textColor={active ? theme.text : theme.muted}
                focusedTextColor={theme.text}
                cursorColor={theme.accent}
                selectionBg={theme.accent}
                selectionFg={theme.background}
                onInput={(next) => props.onHostValueChange?.(next)}
              />
            </box>
            {field.key === 'keyPath' && active && keyOptions.length > 0 ? (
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
      })}
      <text> </text>
      <text fg={theme.muted}>{activeField ? `${activeLabel}: ${fieldHelp}` : ''}</text>
      <text fg={theme.faint}>Enter save · Esc cancel</text>
      <text fg={theme.faint}>Passwords are never stored here.</text>
    </Dialog>
  );
}
