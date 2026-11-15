import React from 'react';
import { Box, Text } from 'ink';
import { OPSH_VERSION } from '../../config/defaults.js';
import { promptTextWidth, visibleMultilineInput } from '../input.js';
import { suggestionWindow, type Suggestion } from '../slash.js';

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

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
      height={3}
      flexShrink={0}
      borderStyle="round"
      borderColor="cyan"
      justifyContent="space-between"
      paddingX={1}
      overflow="hidden"
    >
      <Box flexShrink={1} minWidth={0} marginRight={1}>
        <Text wrap="truncate-end">
          <Text bold color="cyan">
            opsh
          </Text>
          {minimal ? null : <Text dimColor> v{OPSH_VERSION}</Text>}
          {compact ? null : <Text dimColor> · operator shell</Text>}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <Text wrap="truncate-end">
          {minimal ? null : <Text dimColor>hosts </Text>}
          <Text color={props.connected > 0 ? 'green' : 'gray'}>{props.connected}/{props.total}</Text>
          {minimal ? null : <Text dimColor> connected</Text>}
          {usage && !compact ? <Text dimColor> · {usage}</Text> : null}
        </Text>
      </Box>
    </Box>
  );
});

const PROMPT_ACCENT = 'cyan';

function modeColor(mode: string): string {
  if (mode === 'strict') return 'green';
  if (mode === 'balanced') return PROMPT_ACCENT;
  if (mode === 'trusted') return '#FF8700';
  if (mode === 'yolo') return 'red';
  if (mode === 'read-only') return 'gray';
  return 'white';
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
}): React.ReactElement {
  const available = promptTextWidth(props.width);
  const inputView = visibleMultilineInput(props.input, props.cursor, available, props.maxInputLines);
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
  } else if (props.focused && props.input.length === 0) {
    status = 'Enter send · /help for commands';
    compactStatus = 'Enter send · /help';
  }
  const statusWidth = Math.max(14, Math.floor((props.width - 4) * 0.42));
  const shownStatus = status.length <= statusWidth ? status : compactStatus;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={props.focused ? PROMPT_ACCENT : 'gray'}
      paddingX={1}
      flexShrink={0}
    >
      {props.suggestions.length > 0 ? (
        <Box flexDirection="column">
          {suggestionView.items.map((entry, offset) => {
            const index = suggestionView.start + offset;
            return (
              <Text
                key={`${entry.kind}-${entry.label}`}
                color={index === selectedSuggestion ? 'cyan' : undefined}
                wrap="truncate-end"
              >
                {index === selectedSuggestion ? '› ' : '  '}
                <Text bold>{entry.label.padEnd(labelWidth)}</Text>
                <Text dimColor> {entry.description}</Text>
              </Text>
            );
          })}
        </Box>
      ) : null}
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
        {inputView.lines.map((line, index) => {
          const prefix = index === 0 ? (inputView.startLine === 0 ? '❯ ' : '… ') : '  ';
          return (
            <Box key={`${inputView.startLine + index}-${index}`} flexDirection="row">
              <Text color={props.focused ? 'cyan' : 'gray'}>{prefix}</Text>
              <Text>{line.before}</Text>
              {props.focused && line.cursor ? <Text color="cyan">▌</Text> : null}
              <Text>{line.after}</Text>
            </Box>
          );
        })}
      </Box>
      <Box justifyContent="space-between">
        <Box flexGrow={1} flexShrink={1} minWidth={0} marginRight={1}>
          <Text wrap="truncate-end">
            <Text color="blue">{props.targetLabel}</Text>
            <Text dimColor> · </Text>
            <Text
              color={yolo ? 'white' : modeColor(props.approvalMode)}
              backgroundColor={yolo ? 'red' : undefined}
              bold={yolo}
            >
              {props.approvalMode}
              {props.approvalLocked ? ' (locked)' : ''}
            </Text>
            <Text dimColor> · </Text>
            <Text dimColor>{props.modelLabel}</Text>
            {props.effort !== 'default' ? (
              <>
                <Text dimColor> (</Text>
                <Text color="yellow">{props.effort}</Text>
                <Text dimColor>)</Text>
              </>
            ) : null}
          </Text>
        </Box>
        {shownStatus ? (
          <Box flexShrink={0} width={Math.min(shownStatus.length, statusWidth)}>
            <Text dimColor wrap="truncate-end">
              {shownStatus}
            </Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
