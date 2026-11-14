import React from 'react';
import { Box, Text } from 'ink';
import { OPSH_VERSION } from '../../config/defaults.js';
import { visibleMultilineInput } from '../input.js';
import { suggestionWindow, type Suggestion } from '../slash.js';

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function Header(props: {
  width: number;
  connected: number;
  total: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}): React.ReactElement {
  const tokens = props.usage.inputTokens + props.usage.outputTokens;
  const usage = tokens > 0
    ? `${formatTokens(tokens)} tok${props.width >= 100 ? ` · $${props.usage.costUsd.toFixed(4)}` : ''}`
    : '';
  return (
    <Box
      borderStyle="single"
      borderColor="cyan"
      justifyContent="space-between"
      paddingX={1}
      flexShrink={0}
    >
      <Text>
        <Text bold color="cyan">
          opsh
        </Text>
        <Text dimColor> v{OPSH_VERSION}</Text>
        <Text dimColor> · operator shell</Text>
      </Text>
      <Text>
        <Text color={props.connected > 0 ? 'green' : 'gray'}>{props.connected}</Text>
        <Text dimColor>/{props.total} connected</Text>
        {usage ? <Text dimColor> · {usage}</Text> : null}
      </Text>
    </Box>
  );
}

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
}): React.ReactElement {
  const available = Math.max(10, props.width - 8);
  const inputView = visibleMultilineInput(props.input, props.cursor, available, props.maxInputLines);
  const suggestionView = suggestionWindow(props.suggestions, props.suggestionIndex, 8);
  const selectedSuggestion = Math.min(props.suggestionIndex, Math.max(0, props.suggestions.length - 1));
  const yolo = props.approvalMode === 'yolo';

  let status = '';
  if (props.suggestions.length > 0) {
    status = `Tab complete · ↑/↓ select${
      props.suggestions.length > suggestionView.items.length
        ? ` · ${selectedSuggestion + 1}/${props.suggestions.length}`
        : ''
    }`;
  } else if (props.running) {
    status = 'running · /stop';
  } else if (props.scrollBack > 0) {
    status = `↑ ${props.scrollBack} line(s) · End`;
  } else if (inputView.totalLines > inputView.lines.length) {
    status = `lines ${inputView.startLine + 1}-${inputView.endLine}/${inputView.totalLines} · ↑/↓ lines`;
  } else if (props.focused && inputView.totalLines > 1) {
    status = '↑/↓ lines · Ctrl+J newline';
  } else if (props.focused && props.input.length === 0) {
    status = 'Enter send · /help';
  }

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
              <Text key={`${entry.kind}-${entry.label}`} color={index === selectedSuggestion ? 'cyan' : undefined}>
                {index === selectedSuggestion ? '› ' : '  '}
                <Text bold>{entry.label.padEnd(14)}</Text>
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
        <Box flexShrink={1} minWidth={0}>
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
                <Text dimColor> · </Text>
                <Text color="yellow">{props.effort}</Text>
              </>
            ) : null}
          </Text>
        </Box>
        {status ? <Text dimColor>{status}</Text> : null}
      </Box>
    </Box>
  );
}
