import React from 'react';
import { OPSH_VERSION } from '../../config/defaults.js';
import { inputSegments, promptTextWidth, splitCaret, visibleMultilineInput } from '../input.js';
import { normalizeTextSelection, type TextSelectionRange } from '../selection.js';
import { suggestionWindow, type Suggestion } from '../slash.js';
import { policyColor, theme } from '../theme.js';
import { Caret } from './Caret.js';
import { textAttributes } from './style.js';

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

/**
 * Flat top bar: brand and secondary labels on the left, connection state and
 * usage on the right. A single rule underneath separates it from the body.
 */
export const Header = React.memo(function Header(props: {
  width: number;
  connected: number;
  total: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}): React.ReactNode {
  const tokens = props.usage.inputTokens + props.usage.outputTokens;
  const usage = tokens > 0
    ? `${formatTokens(tokens)} tok${props.width >= 100 ? ` · $${props.usage.costUsd.toFixed(4)}` : ''}`
    : '';
  const compact = props.width < 72;
  const minimal = props.width < 50;
  return (
    <box
      flexDirection="row"
      height={2}
      flexShrink={0}
      border={['bottom']}
      borderColor={theme.border}
      justifyContent="space-between"
      paddingX={1}
      overflow="hidden"
    >
      <box flexShrink={1} minWidth={0} marginRight={2}>
        <text selectable={false} wrapMode="none" truncate>
          <span attributes={textAttributes({ bold: true })} fg={theme.accent}>
            ❯
          </span>
          <span attributes={textAttributes({ bold: true })} fg={theme.text}>
            {' '}
            opsh
          </span>
          {minimal ? null : <span fg={theme.faint}> v{OPSH_VERSION}</span>}
          {compact ? null : <span fg={theme.muted}> · operator shell</span>}
        </text>
      </box>
      <box flexShrink={0}>
        <text selectable={false} wrapMode="none" truncate>
          <span fg={props.connected > 0 ? theme.success : theme.faint}>●</span>
          <span fg={theme.text}> {props.connected}</span>
          <span fg={theme.muted}>/{props.total}</span>
          {minimal ? null : <span fg={theme.muted}> hosts</span>}
          {usage && !compact ? <span fg={theme.muted}> · {usage}</span> : null}
        </text>
      </box>
    </box>
  );
});

function highlightedText(
  text: string,
  absoluteStart: number,
  selection: { start: number; end: number },
): React.ReactNode {
  const chars = Array.from(text);
  const from = Math.max(0, Math.min(chars.length, selection.start - absoluteStart));
  const to = Math.max(0, Math.min(chars.length, selection.end - absoluteStart));
  if (to <= from) return text;
  return (
    <>
      {chars.slice(0, from).join('')}
      <span fg={theme.background} bg={theme.text}>{chars.slice(from, to).join('')}</span>
      {chars.slice(to).join('')}
    </>
  );
}

export function InputBar(props: {
  width: number;
  input: string;
  cursor: number;
  maxInputLines: number;
  focused: boolean;
  targetLabel: string;
  modelLabel: string;
  effort: string;
  approvalMode: string;
  approvalLocked: boolean;
  running: boolean;
  scrollBack: number;
  suggestions: Suggestion[];
  suggestionIndex: number;
  maxSuggestionRows?: number;
  inputSelection?: TextSelectionRange;
}): React.ReactNode {
  const available = promptTextWidth(props.width);
  const inputView = visibleMultilineInput(props.input, props.cursor, available, props.maxInputLines);
  const segments = inputSegments(props.input, available);
  const textSelection = props.inputSelection
    ? normalizeTextSelection(props.inputSelection)
    : undefined;
  const selecting = Boolean(textSelection && textSelection.end > textSelection.start);
  const suggestionView = suggestionWindow(
    props.suggestions,
    props.suggestionIndex,
    props.maxSuggestionRows ?? 8,
  );
  const selectedSuggestion = Math.min(props.suggestionIndex, Math.max(0, props.suggestions.length - 1));
  const labelWidth = Math.min(
    18,
    Math.max(0, ...suggestionView.items.map((entry) => entry.label.length)),
  );
  const yolo = props.approvalMode === 'yolo';

  let status = '';
  let compactStatus = '';
  if (props.suggestions.length > 0) {
    const counter =
      props.suggestions.length > suggestionView.items.length
        ? ` · ${selectedSuggestion + 1}/${props.suggestions.length}`
        : '';
    status = `Tab/Enter complete · ↑/↓ move${counter}`;
    compactStatus = `Tab/Enter · ↑/↓${counter}`;
  } else if (props.running) {
    status = 'running · /stop or Ctrl+C to cancel';
    compactStatus = 'running · /stop';
  } else if (props.scrollBack > 0) {
    status = `scrolled ↑ ${props.scrollBack} line(s) · Ctrl+End to follow`;
    compactStatus = `↑ ${props.scrollBack} lines · Ctrl+End`;
  } else if (inputView.totalLines > inputView.lines.length) {
    status = `lines ${inputView.startLine + 1}-${inputView.endLine}/${inputView.totalLines} · ↑/↓ lines`;
    compactStatus = `lines ${inputView.startLine + 1}-${inputView.endLine}/${inputView.totalLines} · ↑/↓`;
  } else if (props.focused && inputView.totalLines > 1) {
    status = '↑/↓ lines · Ctrl+J newline';
    compactStatus = '↑/↓ lines · Ctrl+J';
  }
  const statusWidth = Math.max(14, Math.floor((props.width - 2) * 0.42));
  const shownStatus = status.length <= statusWidth ? status : compactStatus;
  const placeholder = props.input.length === 0 && props.focused;

  return (
    <box
      flexDirection="column"
      border={['top', 'bottom']}
      borderColor={props.focused ? theme.accent : theme.border}
      paddingX={1}
      flexShrink={0}
    >
      {props.suggestions.length > 0 ? (
        <box flexDirection="column">
          {suggestionView.items.map((entry, offset) => {
            const index = suggestionView.start + offset;
            const selected = index === selectedSuggestion;
            return (
              <text
                key={`${entry.kind}-${entry.label}`}
                fg={selected ? theme.accent : undefined}
                wrapMode="none"
                truncate
              >
                {selected ? '› ' : '  '}
                <span attributes={textAttributes({ bold: selected })} fg={theme.text}>
                  {entry.label.padEnd(labelWidth)}
                </span>
                <span fg={theme.muted}> {entry.description}</span>
              </text>
            );
          })}
        </box>
      ) : null}
      <box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
        {inputView.lines.map((line, index) => {
          const prefix = index === 0 ? (inputView.startLine === 0 ? '❯ ' : '… ') : '  ';
          const atCursor = props.focused && line.cursor;
          const caret = atCursor ? splitCaret(line.after) : undefined;
          const segment = segments[inputView.startLine + index];
          const lineStart = segment?.start ?? 0;
          return (
            <box key={`${inputView.startLine + index}-${index}`} flexDirection="row">
              <text selectable={false} fg={props.focused ? theme.accent : theme.faint}>{prefix}</text>
              {selecting && textSelection ? (
                <text selectable={false}>{highlightedText(line.before + line.after, lineStart, textSelection)}</text>
              ) : atCursor && caret ? (
                <text selectable={false}>
                  {line.before}
                  <Caret key={`${props.cursor}-${index}`} char={caret.caret} />
                  {caret.rest}
                </text>
              ) : (
                <text selectable={false}>
                  {line.before}
                  {line.after}
                </text>
              )}
              {placeholder && index === 0 ? <text selectable={false} fg={theme.faint}>Ask anything…</text> : null}
            </box>
          );
        })}
      </box>
      <box flexDirection="row" justifyContent="space-between">
        <box flexGrow={1} flexShrink={1} minWidth={0} marginRight={1}>
          <text selectable={false} wrapMode="none" truncate>
            <span fg={theme.info}>{props.targetLabel}</span>
            <span fg={theme.faint}> · </span>
            <span
              fg={yolo ? theme.text : policyColor(props.approvalMode)}
              bg={yolo ? theme.error : undefined}
              attributes={textAttributes({ bold: yolo })}
            >
              {props.approvalMode}
              {props.approvalLocked ? ' (locked)' : ''}
            </span>
            <span fg={theme.faint}> · </span>
            <span fg={theme.muted}>{props.modelLabel}</span>
            {props.effort !== 'default' && props.width >= 64 ? (
              <>
                <span fg={theme.faint}> (</span>
                <span fg={theme.yellow}>{props.effort}</span>
                <span fg={theme.faint}>)</span>
              </>
            ) : null}
          </text>
        </box>
        {shownStatus ? (
          <box flexShrink={0} width={Math.min(shownStatus.length, statusWidth)}>
            <text selectable={false} fg={theme.faint} wrapMode="none" truncate>
              {shownStatus}
            </text>
          </box>
        ) : null}
      </box>
    </box>
  );
}
