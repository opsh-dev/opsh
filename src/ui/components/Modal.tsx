import React from 'react';
import type { ScrollBoxRenderable, TextareaRenderable } from '@opentui/core';
import {
  BORDER_STYLE,
  GLYPHS,
  SPACING,
  overlayContentWidth,
} from '../design.js';
import { approvalIncludesGrant } from '../../core/approvals.js';
import type { DialogActionGroups } from '../dialogActions.js';
import type { Interaction } from '../interaction/types.js';
import {
  approvalDialogLayout,
  approvalDialogWidth,
  approvalDetailText,
  answerChoiceLines,
  answerChoiceMaxRows,
  CUSTOM_ANSWER_LABEL,
} from '../interaction/approvalView.js';
import { caretProps } from './Caret.js';
import { RiskBadge } from './Badge.js';
import {
  FormBody,
  formActions,
  formTitle,
} from './FormBody.js';
import { FormField } from './FormField.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

function Dialog(props: {
  width: number;
  height: number;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerRight?: React.ReactNode;
  actions?: DialogActionGroups;
  onClose?: () => void;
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
      <OverlayFrame
        title={props.title}
        subtitle={props.subtitle}
        headerRight={props.headerRight}
        actions={props.actions}
        onClose={props.onClose}
        width={approvalDialogWidth(props.width)}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {props.children}
      </OverlayFrame>
    </box>
  );
}

export function Modal(props: {
  interaction: Interaction;
  width: number;
  height: number;
  onDetailScroll?: (offset: number) => void;
  onDraftChange?: (text: string) => void;
  onAnswerIndexChange?: (index: number) => void;
  onChooseAnswer?: (index: number) => void;
  onAnswerChange?: (value: string) => void;
  onSubmitAnswer?: () => void;
  /** Native scrollbox for a wrapped answer list, paged by the key handler. */
  answerScrollRef?: React.RefObject<ScrollBoxRenderable | null>;
  onHostValueChange?: (value: string) => void;
  onHostChooseChoice?: (value: string) => void;
  onHostFocusField?: (index: number) => void;
  onGroupValueChange?: (value: string) => void;
  onSubmitGroup?: () => void;
  onTextValueChange?: (value: string) => void;
  onSubmitText?: () => void;
  onSubmitSecret?: () => void;
  onApprove?: () => void;
  onApproveForTask?: () => void;
  onDeny?: () => void;
  onEditPlan?: () => void;
  onBack?: () => void;
  onSavePlan?: () => void;
  onConfirm?: (approved: boolean) => void;
  onCancelInteraction?: () => void;
  onSaveHostForm?: () => void;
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
    // Plans are operator edits; questions carry no command risk and
    // read as informational.
    const editing = interaction.mode === 'edit-plan';
    const editable = request.kind === 'plan' || request.kind === 'runbook-save';
    const answer = interaction.mode === 'answer';
    const options = request.options ?? [];
    const answerSelecting = answer && !interaction.answerCustom && options.length > 0;
    const sessionTitle = interaction.sessionTitle?.trim();
    const sessionLabel = sessionTitle ? `Session "${sessionTitle}"` : undefined;
    const subtitleNotes = [
      sessionLabel,
      editing
        ? request.kind === 'runbook-save'
          ? 'Edit the runbook YAML inline'
          : 'Edit the plan inline'
        : undefined,
    ].filter((value): value is string => Boolean(value));
    const subtitle =
      subtitleNotes.length > 0 ? subtitleNotes.join(` ${GLYPHS.separator} `) : undefined;
    const answerRows = answer
      ? answerChoiceMaxRows(props.height, {
          choices: options.length,
          subtitle: Boolean(subtitle),
          lines: answerChoiceLines(options, props.width),
        })
      : 0;
    const detailText = editing ? interaction.draft : approvalDetailText(request);
    const layout = approvalDialogLayout(props.width, props.height, detailText, {
      editing,
      answerRows,
      subtitle: Boolean(subtitle),
    });
    const viewport = layout.viewport;
    const actions: DialogActionGroups = editing
      ? {
          secondary: [{ label: 'back', key: 'Esc', onTrigger: props.onBack }],
          primary: [{ label: 'save', key: 'Ctrl+S', onTrigger: props.onSavePlan }],
        }
      : answerSelecting
        ? {
            secondary: [{ label: 'cancel', key: 'Esc', onTrigger: props.onDeny }],
            primary: [
              {
                label: 'choose',
                key: 'Enter',
                onTrigger: () => props.onChooseAnswer?.(interaction.answerIndex),
              },
            ],
          }
        : answer
          ? {
              secondary: [
                {
                  label: options.length > 0 ? 'back' : 'cancel',
                  key: 'Esc',
                  onTrigger: options.length > 0 ? props.onBack : props.onDeny,
                },
              ],
              primary: [{ label: 'submit', key: 'Enter', onTrigger: props.onSubmitAnswer }],
            }
          : {
              secondary: [
                ...(editable
                  ? [{ label: 'edit', key: 'e', onTrigger: props.onEditPlan }]
                  : []),
                { label: 'deny', key: 'n', onTrigger: props.onDeny },
              ],
              // Primary actions are never dropped, so the wider grant stays visible on narrow terminals.
              primary: [
                ...(request.taskGrant && !approvalIncludesGrant(request)
                  ? [{ label: 'allow for task', key: 'a', onTrigger: props.onApproveForTask }]
                  : []),
                { label: 'approve', key: 'y', onTrigger: props.onApprove },
              ],
            };
    const onClose =
      editing || (answer && !answerSelecting && options.length > 0)
        ? props.onBack
        : props.onDeny;
    return (
      <Dialog
        width={props.width}
        height={props.height}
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
        actions={actions}
        onClose={onClose}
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
              scrollRef={props.answerScrollRef}
              wrap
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

  const submit =
    interaction.type === 'secret'
      ? props.onSubmitSecret
      : interaction.type === 'text-prompt'
        ? props.onSubmitText
        : interaction.type === 'group-form'
          ? props.onSubmitGroup
          : interaction.type === 'host-form'
            ? props.onSaveHostForm
            : undefined;
  return (
    <Dialog
      width={props.width}
      height={props.height}
      title={formTitle(interaction)}
      actions={formActions(interaction, {
        onCancel: props.onCancelInteraction,
        onSubmit: submit,
        onConfirm: props.onConfirm,
      })}
      onClose={
        interaction.type === 'confirm'
          ? () => props.onConfirm?.(false)
          : props.onCancelInteraction
      }
    >
      <FormBody
        interaction={interaction}
        width={contentWidth}
        onHostValueChange={props.onHostValueChange}
        onHostChooseChoice={props.onHostChooseChoice}
        onHostFocusField={props.onHostFocusField}
        onGroupValueChange={props.onGroupValueChange}
        onSubmitGroup={props.onSubmitGroup}
        onTextValueChange={props.onTextValueChange}
        onSubmitText={props.onSubmitText}
      />
    </Dialog>
  );
}
