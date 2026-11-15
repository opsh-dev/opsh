import React from 'react';
import { Box, Text } from 'ink';
import { OPSH_VERSION } from '../../config/defaults.js';
import { inputSegments, promptTextWidth, splitCaret, visibleMultilineInput } from '../input.js';
import { normalizeTextSelection, type TextSelectionRange } from '../selection.js';
import { suggestionWindow, type Suggestion } from '../slash.js';
import { policyColor, theme } from '../theme.js';
import { Caret } from './Caret.js';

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
}): React.ReactElement {
  const tokens = props.usage.inputTokens + props.usage.outputTokens;
  const usage = tokens > 0
    ? `${formatTokens(tokens)} tok${props.width >= 100 ? ` · $${props.usage.costUsd.toFixed(4)}` : ''}`
    : '';
  const compact = props.width < 72;
  const minimal = props.width < 50;
  return (
    <Box
      flexDirection="row"
      height={2}
      flexShrink={0}
      borderStyle="single"
      borderTop={false}
      borderLeft={false}
      borderRight={false}
      borderColor={theme.border}
      justifyContent="space-between"
      paddingX={1}
      overflow="hidden"
    >
      <Box flexShrink={1} minWidth={0} marginRight={2}>
        <Text wrap="truncate-end">
          <Text bold color={theme.accent}>
            ❯
          </Text>
          <Text bold color={theme.text}>
            {' '}
            opsh
          </Text>
          {minimal ? null : <Text color={theme.faint}> v{OPSH_VERSION}</Text>}
          {compact ? null : <Text color={theme.muted}> · operator shell</Text>}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color={props.connected > 0 ? theme.success : theme.faint}>●</Text>
          <Text color={theme.text}> {props.connected}</Text>
          <Text color={theme.muted}>/{props.total}</Text>
          {minimal ? null : <Text color={theme.muted}> hosts</Text>}
          {usage && !compact ? <Text color={theme.muted}> · {usage}</Text> : null}
        </Text>
      </Box>
    </Box>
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
      <Text inverse>{chars.slice(from, to).join('')}</Text>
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
}): React.ReactElement {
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
    <Box
      flexDirection="column"
      borderStyle="single"
      borderLeft={false}
      borderRight={false}
      borderTopColor={props.focused ? theme.accent : theme.border}
      borderBottomColor={props.focused ? theme.accent : theme.border}
      paddingX={1}
      flexShrink={0}
    >
      {props.suggestions.length > 0 ? (
        <Box flexDirection="column">
          {suggestionView.items.map((entry, offset) => {
            const index = suggestionView.start + offset;
            const selected = index === selectedSuggestion;
            return (
              <Text
                key={`${entry.kind}-${entry.label}`}
                color={selected ? theme.accent : undefined}
                wrap="truncate-end"
              >
                {selected ? '› ' : '  '}
                <Text bold={selected} color={theme.text}>
                  {entry.label.padEnd(labelWidth)}
                </Text>
                <Text color={theme.muted}> {entry.description}</Text>
              </Text>
            );
          })}
        </Box>
      ) : null}
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
        {inputView.lines.map((line, index) => {
          const prefix = index === 0 ? (inputView.startLine === 0 ? '❯ ' : '… ') : '  ';
          const atCursor = props.focused && line.cursor;
          const caret = atCursor ? splitCaret(line.after) : undefined;
          const segment = segments[inputView.startLine + index];
          const lineStart = segment?.start ?? 0;
          return (
            <Box key={`${inputView.startLine + index}-${index}`} flexDirection="row">
              <Text color={props.focused ? theme.accent : theme.faint}>{prefix}</Text>
              {selecting && textSelection ? (
                <Text>{highlightedText(line.before + line.after, lineStart, textSelection)}</Text>
              ) : atCursor && caret ? (
                <>
                  <Text>{line.before}</Text>
                  <Caret key={`${props.cursor}-${index}`} char={caret.caret} />
                  <Text>{caret.rest}</Text>
                </>
              ) : (
                <Text>
                  {line.before}
                  {line.after}
                </Text>
              )}
              {placeholder && index === 0 ? <Text color={theme.faint}>Ask anything…</Text> : null}
            </Box>
          );
        })}
      </Box>
      <Box justifyContent="space-between">
        <Box flexGrow={1} flexShrink={1} minWidth={0} marginRight={1}>
          <Text wrap="truncate-end">
            <Text color={theme.info}>{props.targetLabel}</Text>
            <Text color={theme.faint}> · </Text>
            <Text
              color={yolo ? theme.text : policyColor(props.approvalMode)}
              backgroundColor={yolo ? theme.error : undefined}
              bold={yolo}
            >
              {props.approvalMode}
              {props.approvalLocked ? ' (locked)' : ''}
            </Text>
            <Text color={theme.faint}> · </Text>
            <Text color={theme.muted}>{props.modelLabel}</Text>
            {props.effort !== 'default' && props.width >= 64 ? (
              <>
                <Text color={theme.faint}> (</Text>
                <Text color={theme.yellow}>{props.effort}</Text>
                <Text color={theme.faint}>)</Text>
              </>
            ) : null}
          </Text>
        </Box>
        {shownStatus ? (
          <Box flexShrink={0} width={Math.min(shownStatus.length, statusWidth)}>
            <Text color={theme.faint} wrap="truncate-end">
              {shownStatus}
            </Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
