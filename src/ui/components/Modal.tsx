import React from 'react';
import type { ScrollBoxRenderable, TextareaRenderable } from '@opentui/core';
import {
  BORDER_STYLE,
  GLYPHS,
  HINTS,
  KEY_LABELS,
  SPACING,
  fitHints,
  overlayContentWidth,
  type KeyHint,
} from '../design.js';
import { riskTone, type OverlayTone } from '../theme.js';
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
import { countLabel } from '../format.js';
import { caretProps } from './Caret.js';
import { RiskBadge } from './Badge.js';
import { FormField, InlineChoices, formLabelColumns } from './FormField.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

function Dialog(props: {
  width: number;
  height: number;
  tone: OverlayTone;
  frameless?: boolean;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerRight?: React.ReactNode;
  hints?: readonly KeyHint[];
  hintPrefix?: string;
  children: React.ReactNode;
}): React.ReactNode {
  const panel = (
    <OverlayFrame
      title={props.title}
      subtitle={props.subtitle}
      headerRight={props.headerRight}
      hints={props.hints}
      hintPrefix={props.hintPrefix}
      width={approvalDialogWidth(props.width)}
      tone={props.tone}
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
  name: `required${GLYPHS.separator}unique host name used by /target and the sidebar`,
  address: `required${GLYPHS.separator}hostname or IP address`,
  port: `SSH port${GLYPHS.separator}default 22${GLYPHS.separator}1-65535`,
  user: `required${GLYPHS.separator}SSH login user${GLYPHS.separator}defaults to your local username`,
  auth: `required${GLYPHS.separator}SSH authentication method`,
  keyPath: `required for key auth${GLYPHS.separator}${KEY_LABELS.upDown} pick a discovered key or type a path`,
  tags: `optional${GLYPHS.separator}comma-separated tags shown in the /target picker`,
  group: `optional${GLYPHS.separator}sidebar group heading`,
  proxyJump: `optional${GLYPHS.separator}jump host: host, user@host, or user@host:port`,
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
  const caret = caretProps(theme);
  const { interaction } = props;
  const contentWidth = overlayContentWidth(approvalDialogWidth(props.width));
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
    // Plans are operator edits; questions and target-set confirmations carry
    // no command risk and read as informational.
    const tone: OverlayTone =
      request.kind === 'plan' ? 'accent' : risk ? riskTone(risk) : 'info';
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
    const page = pageHint ? [pageHint] : [];
    const hints: KeyHint[] = editing
      ? [HINTS.approveEdit, HINTS.back]
      : answerSelecting
        ? [HINTS.move, HINTS.select, HINTS.deny, ...page]
        : answer
          ? [
              HINTS.submit,
              options.length > 0
                ? HINTS.back
                : { keys: KEY_LABELS.escape, label: HINTS.deny.label },
            ]
          : request.kind === 'plan'
            ? [HINTS.approve, HINTS.editPlan, HINTS.deny, ...page]
            : request.kind === 'question'
              ? [HINTS.submit, HINTS.deny, ...page]
              : [HINTS.approve, HINTS.deny, ...page];
    const fittedHints = fitHints(
      hints,
      contentWidth - (position ? position.length + GLYPHS.separator.length : 0),
    );
    return (
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        tone={tone}
        title={request.title}
        subtitle={subtitle}
        headerRight={
          risk ? (
            <RiskBadge risk={risk} />
          ) : request.kind === 'question' && request.hosts.length > 0 ? (
            <text fg={theme.text.faint}>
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
          borderColor={theme.background.raised.high}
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
              textColor={theme.text.base}
              focusedTextColor={theme.text.base}
              {...caret}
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
                  fg={theme.text.base}
                  addedBg={theme.diff.background.added}
                  removedBg={theme.diff.background.removed}
                  contextBg={theme.diff.background.context}
                  addedContentBg={theme.diff.background.added}
                  removedContentBg={theme.diff.background.removed}
                  contextContentBg={theme.diff.background.context}
                  addedSignColor={theme.diff.text.added}
                  removedSignColor={theme.diff.text.removed}
                  lineNumberFg={theme.text.faint}
                  lineNumberBg={theme.diff.lineNumber.background.added}
                />
              ) : (
                <text wrapMode="word" width="100%" fg={theme.text.base}>{detailText}</text>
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
              emptyMessage="No options available"
              onHover={props.onAnswerIndexChange}
              onChoose={props.onChooseAnswer}
            />
          </box>
        ) : answer ? (
          <FormField
            label="Answer"
            width={contentWidth}
            focused
            value={interaction.answer}
            onInput={(value) => props.onAnswerChange?.(value)}
            onSubmit={() => props.onSubmitAnswer?.()}
          />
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
        tone="danger"
        title={interaction.title}
        hints={[HINTS.confirm, HINTS.decline]}
      >
        <text fg={theme.text.base}>{clip(interaction.detail, 12)}</text>
      </Dialog>
    );
  }

  if (interaction.type === 'secret') {
    return (
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        tone="warning"
        title={interaction.title}
        hints={[HINTS.submit, HINTS.cancel]}
      >
        <text fg={theme.text.base}>{interaction.label}</text>
        <FormField
          label="Secret"
          width={contentWidth}
          focused
          masked
          value={interaction.value}
        />
        <text fg={theme.text.faint}>
          {interaction.footer ?? 'Input is hidden and kept in memory only.'}
        </text>
      </Dialog>
    );
  }

  if (interaction.type === 'group-form') {
    return (
      <Dialog
        frameless={props.frameless}
        width={props.width}
        height={props.height}
        tone="accent"
        title={interaction.title}
        hints={[HINTS.save, HINTS.cancel]}
      >
        <FormField
          label={interaction.label}
          width={contentWidth}
          focused
          value={interaction.value}
          onInput={(value) => props.onGroupValueChange?.(value)}
          onSubmit={() => props.onSubmitGroup?.()}
        />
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
      ? `${interaction.values.auth}${GLYPHS.separator}${authHelp}${GLYPHS.separator}${KEY_LABELS.leftRight} to change`
      : activeField === 'keyPath' && keyOptions.length === 0
        ? `required for key auth${GLYPHS.separator}type a private key path; no keys found in ~/.ssh`
        : activeField
          ? FIELD_HELP[activeField]
          : '';
  const choiceIndent = formLabelColumns(FORM_LABEL_WIDTH) + SPACING.xs;
  return (
    <Dialog
      frameless={props.frameless}
      width={props.width}
      height={props.height}
      tone="accent"
      title={interaction.mode === 'add' ? 'Add host' : `Edit host ${interaction.originalName ?? ''}`}
      hints={[HINTS.save, HINTS.nextField, HINTS.cancel]}
    >
      {fields.map((field, index) => {
        const value = interaction.values[field.key];
        const active = index === interaction.fieldIndex;
        if (field.key === 'auth') {
          return (
            <box key={field.key} flexDirection="column">
              <FormField
                label={field.label}
                labelWidth={FORM_LABEL_WIDTH}
                width={contentWidth}
                focused={active}
                value={value}
              >
                <text
                  attributes={textAttributes({ bold: active })}
                  fg={active ? theme.text.base : theme.text.muted}
                  wrapMode="none"
                  truncate
                >
                  {active ? `${GLYPHS.chevronLeft} ${value} ${GLYPHS.chevronRight}` : value}
                </text>
              </FormField>
              {active ? (
                <InlineChoices
                  options={HOST_AUTH_OPTIONS}
                  value={value}
                  visible={3}
                  indent={choiceIndent}
                />
              ) : null}
            </box>
          );
        }
        return (
          <box key={field.key} flexDirection="column">
            <FormField
              label={field.label}
              labelWidth={FORM_LABEL_WIDTH}
              width={contentWidth}
              focused={active}
              value={value}
              onInput={(next) => props.onHostValueChange?.(next)}
            />
            {field.key === 'keyPath' && active && keyOptions.length > 0 ? (
              <InlineChoices
                options={keyOptions}
                value={value}
                visible={2}
                indent={choiceIndent}
              />
            ) : null}
          </box>
        );
      })}
      <text fg={theme.text.muted}>{activeField ? `${activeLabel}: ${fieldHelp}` : ''}</text>
      <text fg={theme.text.faint}>Passwords are never stored here.</text>
    </Dialog>
  );
}
