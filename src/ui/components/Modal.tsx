import React from 'react';
import type { ScrollBoxRenderable, TextareaRenderable } from '@opentui/core';
import {
  BORDER_STYLE,
  GLYPHS,
  HINTS,
  KEY_LABELS,
  SPACING,
  fitHints,
  type KeyHint,
} from '../design.js';
import { TRANSPARENT } from '../theme.js';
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
import { RiskBadge } from './Badge.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

function Dialog(props: {
  width: number;
  height: number;
  color?: string;
  frameless?: boolean;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerRight?: React.ReactNode;
  hints?: readonly KeyHint[];
  hintPrefix?: string;
  children: React.ReactNode;
}): React.ReactNode {
  const theme = useTheme();
  const panel = (
    <OverlayFrame
      title={props.title}
      subtitle={props.subtitle}
      headerRight={props.headerRight}
      hints={props.hints}
      hintPrefix={props.hintPrefix}
      width={approvalDialogWidth(props.width)}
      borderColor={props.color ?? theme.border.default}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {props.children}
    </OverlayFrame>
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
  return `${lines.slice(0, maxLines).join('\n')}\n${GLYPHS.ellipsis} ${countLabel(lines.length - maxLines, 'more line')}`;
}

const FORM_FIELDS: Array<{ key: keyof HostFormValues; label: string }> = [
  { key: 'name', label: 'Name' },
  { key: 'address', label: 'Address' },
  { key: 'port', label: 'Port' },
  { key: 'user', label: 'User' },
  { key: 'auth', label: 'Auth' },
  { key: 'keyPath', label: 'Key path' },
  { key: 'tags', label: 'Tags' },
  { key: 'group', label: 'Group' },
  { key: 'proxyJump', label: 'Proxy jump' },
];

const FORM_LABEL_WIDTH = Math.max(...FORM_FIELDS.map((field) => field.label.length));

/** What the active host-form field expects, shown below the fields. */
const FIELD_HELP: Record<keyof HostFormValues, string> = {
  name: 'required · unique host name used by /target and the sidebar',
  address: 'required · hostname or IP address',
  port: 'SSH port · default 22 · 1-65535',
  user: 'required · SSH login user · defaults to your local username',
  auth: 'required · SSH authentication method',
  keyPath: `required for key auth · ${KEY_LABELS.upDown} pick a discovered key or type a path`,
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
    // Writes are modifying even though the engine's approval request omits a
    // risk field for them; never paint a write as a safe action.
    const risk =
      request.risk ?? (request.kind === 'write-file' ? 'modifying' : undefined);
    const titleColor =
      request.kind === 'plan'
        ? theme.accent.primary
        : risk === 'destructive'
          ? theme.risk.destructive
          : risk === 'modifying'
            ? theme.risk.modify
            : theme.risk.safe;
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
    const position =
      scrollable && !editing
        ? `Ln ${Math.min(layout.totalLines, interaction.detailScroll + 1)}/${layout.totalLines}`
        : '';
    const subtitle = multiHost
      ? 'Applies to the whole target set'
      : editing
        ? 'Edit the plan inline'
        : undefined;
    const pageHint = scrollable ? HINTS.page : undefined;
    const deny = { keys: 'n/Esc', label: 'deny' };
    const hints: KeyHint[] = editing
      ? [{ keys: KEY_LABELS.ctrlS, label: 'approve' }, HINTS.back]
      : answerSelecting
        ? [HINTS.move, HINTS.select, deny, ...(pageHint ? [pageHint] : [])]
        : answer
          ? [
              HINTS.submit,
              { keys: HINTS.back.keys, label: options.length > 0 ? 'back' : 'deny' },
            ]
          : request.kind === 'plan'
            ? [
                { keys: 'y', label: 'approve' },
                { keys: 'e', label: 'edit' },
                deny,
                ...(pageHint ? [pageHint] : []),
              ]
            : request.kind === 'question'
              ? [HINTS.submit, deny, ...(pageHint ? [pageHint] : [])]
              : [
                  { keys: 'y', label: 'approve' },
                  deny,
                  ...(pageHint ? [pageHint] : []),
                ];
    const contentWidth = approvalDialogWidth(props.width) - 4;
    const fittedHints = fitHints(
      hints,
      contentWidth - (position ? position.length + GLYPHS.separator.length : 0),
    );
    return (
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        color={titleColor}
        title={request.title}
        subtitle={subtitle}
        headerRight={
          risk ? (
            <RiskBadge risk={risk} />
          ) : request.kind === 'question' && request.hosts.length > 0 ? (
            <text fg={theme.text.muted}>
              {request.hosts.length} {request.hosts.length === 1 ? 'host' : 'hosts'}
            </text>
          ) : undefined
        }
        hints={fittedHints}
        hintPrefix={position}
      >
        <box
          flexDirection="column"
          borderStyle={BORDER_STYLE}
          borderColor={theme.border.subtle}
          paddingX={SPACING.xs}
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
              textColor={theme.text.primary}
              focusedTextColor={theme.text.primary}
              cursorColor={theme.accent.primary}
              selectionBg={theme.accent.primary}
              selectionFg={theme.text.inverse}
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
                  fg={theme.text.primary}
                  addedBg={theme.diff.addedBg}
                  removedBg={theme.diff.removedBg}
                  contextBg={theme.diff.contextBg}
                  addedContentBg={theme.diff.addedBg}
                  removedContentBg={theme.diff.removedBg}
                  contextContentBg={theme.diff.contextBg}
                  addedSignColor={theme.diff.addedSign}
                  removedSignColor={theme.diff.removedSign}
                  lineNumberFg={theme.text.muted}
                  lineNumberBg={theme.diff.lineNumberBg}
                />
              ) : (
                <text wrapMode="word" width="100%" fg={theme.text.primary}>{detailText}</text>
              )}
            </scrollbox>
          )}
        </box>
        {answerSelecting ? (
          <box flexDirection="column" height={answerRows}>
            <SearchableList
              items={[...options, CUSTOM_ANSWER_LABEL].map((label, index) => ({
                id: `answer-${index}`,
                label,
              }))}
              index={interaction.answerIndex}
              maxRows={answerRows}
              emptyMessage="No options"
              onHover={props.onAnswerIndexChange}
              onChoose={props.onChooseAnswer}
            />
          </box>
        ) : answer ? (
          <box flexDirection="row">
            <text fg={theme.accent.primary}>answer {GLYPHS.cursor} </text>
            <input
              flexGrow={1}
              value={interaction.answer}
              focused
              backgroundColor={TRANSPARENT}
              textColor={theme.text.primary}
              focusedTextColor={theme.text.primary}
              cursorColor={theme.accent.primary}
              selectionBg={theme.accent.primary}
              selectionFg={theme.text.inverse}
              onInput={(value) => props.onAnswerChange?.(value)}
              onSubmit={() => props.onSubmitAnswer?.()}
            />
          </box>
        ) : null}
      </Dialog>
    );
  }

  if (interaction.type === 'confirm') {
    return (
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        color={theme.risk.destructive}
        title={interaction.title}
        hints={[
          { keys: 'y', label: 'confirm' },
          { keys: 'n', label: 'cancel' },
          HINTS.close,
        ]}
      >
        <text fg={theme.text.primary}>{clip(interaction.detail, 12)}</text>
      </Dialog>
    );
  }

  if (interaction.type === 'secret') {
    return (
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        color={theme.status.warning}
        title={interaction.title}
        hints={[HINTS.submit, HINTS.cancel]}
      >
        <text fg={theme.text.primary}>{interaction.label}</text>
        <text fg={theme.text.primary}>
          <span fg={theme.accent.primary}>secret {GLYPHS.cursor} </span>
          <span>{GLYPHS.mask.repeat(Math.min(48, interaction.value.length))}</span>
          <Caret key={`secret-${interaction.value.length}`} />
        </text>
        <text fg={theme.text.muted}>
          {interaction.footer ?? 'Input is hidden and kept in memory only.'}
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
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        color={theme.accent.primary}
        title={interaction.title}
        hints={[{ keys: KEY_LABELS.enter, label: 'save' }, HINTS.cancel]}
      >
        <box flexDirection="row">
          <text fg={theme.text.secondary}>{interaction.label}: </text>
          <input
            width={inputWidth}
            value={interaction.value}
            focused
            backgroundColor={TRANSPARENT}
            textColor={theme.text.primary}
            focusedTextColor={theme.text.primary}
            cursorColor={theme.accent.primary}
            selectionBg={theme.accent.primary}
            selectionFg={theme.text.inverse}
            onInput={(value) => props.onGroupValueChange?.(value)}
            onSubmit={() => props.onSubmitGroup?.()}
          />
        </box>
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
      ? `${interaction.values.auth} · ${authHelp} · ${KEY_LABELS.leftRight} to change`
      : activeField === 'keyPath' && keyOptions.length === 0
        ? 'required for key auth · type a private key path; no keys found in ~/.ssh'
        : activeField
          ? FIELD_HELP[activeField]
          : '';
  const authView = suggestionWindow(
    HOST_AUTH_OPTIONS,
    Math.max(0, HOST_AUTH_OPTIONS.indexOf(interaction.values.auth as HostAuthOption)),
    3,
  );
  return (
    <Dialog
      frameless={props.frameless}
      width={props.width}
      height={props.height}
      color={theme.accent.primary}
      title={interaction.mode === 'add' ? 'Add host' : `Edit host ${interaction.originalName ?? ''}`}
      hints={[{ keys: KEY_LABELS.tab, label: 'next field' }, { keys: KEY_LABELS.enter, label: 'save' }, HINTS.cancel]}
    >
      {fields.map((field, index) => {
        const value = interaction.values[field.key];
        const active = index === interaction.fieldIndex;
        if (field.key === 'auth') {
          return (
            <box key={field.key} flexDirection="column">
              <text>
                <span fg={active ? theme.accent.primary : theme.text.secondary}>
                  {active ? `${GLYPHS.cursor} ` : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </span>
                <span attributes={textAttributes({ bold: active })} fg={theme.text.primary}>
                  {active ? `${GLYPHS.chevronLeft} ${value} ${GLYPHS.chevronRight}` : value}
                </span>
              </text>
              {active ? (
                <text>
                  {'  '}
                  {authView.start > 0 ? (
                    <span fg={theme.text.muted}>
                      {GLYPHS.ellipsis} ·{' '}
                    </span>
                  ) : null}
                  {authView.items.map((option, optionIndex) => (
                    <React.Fragment key={option}>
                      {optionIndex > 0 ? (
                        <span fg={theme.text.muted}> · </span>
                      ) : null}
                      {option === value ? (
                        <span
                          attributes={textAttributes({ bold: true })}
                          fg={theme.accent.primary}
                        >
                          [{option}]
                        </span>
                      ) : (
                        <span fg={theme.text.secondary}>{option}</span>
                      )}
                    </React.Fragment>
                  ))}
                  {HOST_AUTH_OPTIONS.length > authView.start + authView.items.length ? (
                    <span fg={theme.text.muted}> · {GLYPHS.ellipsis}</span>
                  ) : null}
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
              <text fg={active ? theme.accent.primary : theme.text.secondary}>
                {active ? `${GLYPHS.cursor} ` : '  '}
                {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
              </text>
              <input
                width={inputWidth}
                value={value}
                focused={active}
                backgroundColor={TRANSPARENT}
                textColor={active ? theme.text.primary : theme.text.secondary}
                focusedTextColor={theme.text.primary}
                cursorColor={theme.accent.primary}
                selectionBg={theme.accent.primary}
                selectionFg={theme.text.inverse}
                onInput={(next) => props.onHostValueChange?.(next)}
              />
            </box>
            {field.key === 'keyPath' && active && keyOptions.length > 0 ? (
              <text>
                {'  '}
                {keyView.start > 0 ? <span fg={theme.text.muted}>{GLYPHS.ellipsis} · </span> : null}
                {keyView.items.map((keyPath, offset) => {
                  const selected = keyPath === value;
                  return (
                    <React.Fragment key={keyPath}>
                      {offset > 0 ? <span fg={theme.text.muted}> · </span> : null}
                      {selected ? (
                        <span attributes={textAttributes({ bold: true })} fg={theme.accent.primary}>
                          [{keyPath}]
                        </span>
                      ) : (
                        <span fg={theme.text.secondary}>{keyPath}</span>
                      )}
                    </React.Fragment>
                  );
                })}
                {keyOptions.length > keyView.start + keyView.items.length ? (
                  <span fg={theme.text.muted}> · {GLYPHS.ellipsis}</span>
                ) : null}
              </text>
            ) : null}
          </box>
        );
      })}
      <text fg={theme.text.secondary}>{activeField ? `${activeLabel}: ${fieldHelp}` : ''}</text>
      <text fg={theme.text.muted}>Passwords are never stored here.</text>
    </Dialog>
  );
}
