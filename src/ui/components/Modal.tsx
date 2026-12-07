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
import { FormBody, formHints, formTitle, formTone } from './FormBody.js';
import { FormField } from './FormField.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

function Dialog(props: {
  width: number;
  height: number;
  tone: OverlayTone;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerRight?: React.ReactNode;
  hints?: readonly KeyHint[];
  hintPrefix?: string;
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
        hints={props.hints}
        hintPrefix={props.hintPrefix}
        width={approvalDialogWidth(props.width)}
        tone={props.tone}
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
  onConfirmationChange?: (value: string) => void;
  onSubmitConfirmation?: () => void;
  /** Native scrollbox for a wrapped answer list, paged by the key handler. */
  answerScrollRef?: React.RefObject<ScrollBoxRenderable | null>;
  onHostValueChange?: (value: string) => void;
  onGroupValueChange?: (value: string) => void;
  onSubmitGroup?: () => void;
  onTextValueChange?: (value: string) => void;
  onSubmitText?: () => void;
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
      request.kind === 'plan' || request.kind === 'runbook'
        ? 'accent'
        : risk
          ? riskTone(risk)
          : 'info';
    const editing = interaction.mode === 'edit-plan';
    const multiHost = request.kind === 'multi-host';
    const answer = interaction.mode === 'answer';
    const confirming = Boolean(request.confirmation) && !editing && !answer;
    const options = request.options ?? [];
    const answerSelecting = answer && !interaction.answerCustom && options.length > 0;
    const sessionTitle = interaction.sessionTitle?.trim();
    const sessionLabel = sessionTitle ? `Session "${sessionTitle}"` : undefined;
    const subtitleNotes = [
      sessionLabel,
      multiHost ? 'Applies to the whole target set' : editing ? 'Edit the plan inline' : undefined,
    ].filter((value): value is string => Boolean(value));
    const subtitle =
      subtitleNotes.length > 0 ? subtitleNotes.join(` ${GLYPHS.separator} `) : undefined;
    const answerRows = answer
      ? answerChoiceMaxRows(props.height, {
          multiHost,
          choices: options.length,
          subtitle: Boolean(subtitle),
          lines: answerChoiceLines(options, props.width),
        })
      : 0;
    const detailText = editing ? interaction.draft : approvalDetailText(request);
    const layout = approvalDialogLayout(props.width, props.height, detailText, {
      editing,
      multiHost,
      answerRows,
      subtitle: Boolean(subtitle),
      confirmation: confirming,
    });
    const viewport = layout.viewport;
    const scrollable = layout.maxScroll > 0;
    const position =
      scrollable && !editing
        ? `Ln ${Math.min(layout.totalLines, interaction.detailScroll + 1)}/${layout.totalLines}`
        : '';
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
          : confirming
            ? [HINTS.submit, HINTS.deny, ...page]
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
        ) : confirming ? (
          <FormField
            label={`Type ${request.confirmation}`}
            width={contentWidth}
            focused
            value={interaction.confirmation}
            onInput={(value) => props.onConfirmationChange?.(value)}
            onSubmit={() => props.onSubmitConfirmation?.()}
          />
        ) : null}
      </Dialog>
    );
  }

  return (
    <Dialog
      width={props.width}
      height={props.height}
      tone={formTone(interaction)}
      title={formTitle(interaction)}
      hints={formHints(interaction)}
    >
      <FormBody
        interaction={interaction}
        width={contentWidth}
        onHostValueChange={props.onHostValueChange}
        onGroupValueChange={props.onGroupValueChange}
        onSubmitGroup={props.onSubmitGroup}
        onTextValueChange={props.onTextValueChange}
        onSubmitText={props.onSubmitText}
      />
    </Dialog>
  );
}
